#!/usr/bin/env node

import http, { IncomingMessage, ServerResponse } from "node:http";
import { McpServer, ResourceTemplate  } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { parse } from "graphql/language";
import z from "zod";
import { renderGraphiQL} from "./helpers/graphiql.js";
import type { GraphQLSchema } from "graphql";
import { graphql, print, validate } from "graphql";
import { safeDefaultSchema, safeDefaultRoot } from './safe-defaults';

// Helper imports
import { checkDeprecatedArguments } from "./helpers/deprecation.js";
import {
    introspectLocalSchema,
    introspectSpecificTypes,
    getSafeIntrospectionOptions,
} from "./helpers/introspection.js";
import { registerTool } from "./helpers/tool-registry.js";
import { registerPrompt } from "./helpers/prompt-registry.js";
import { isQueryRelevantToNode, pruneASTForSchema } from "./helpers/routing.js";
import { isDocker } from "./helpers/container.js";
import { evaluateRequest, isLoopbackBind, resolveBindHost } from "./helpers/http-guard.js";
import { subscriptionManager, extractSubscriptionRootFields, attachSubscriptionProxy } from "./helpers/subscriptions.js";
import {
    fetchFollowingTrustedRedirects,
    isConfiguredEndpoint,
    parseEndpointList,
    selectOutboundHeaders,
    withoutBodyHeaders,
    sanitizePublicEndpointUrl,
    sanitizeUrlForLog,
    sanitizeErrorForLog
} from "./helpers/endpoint-scope.js";
import path from "path";

/**
 * Retrieves the current version from package.json
 */
const getVersion = () => {
    try {
        const pkgPath = path.resolve(__dirname, "../package.json");
        const pkg = require(pkgPath);
        return pkg.version;
    } catch {
        return "dev-version";
    }
};

checkDeprecatedArguments();

/**
 * Environment configuration schema - Strict validation
 */
const EnvSchema = z.object({
    NAME: z.string().default("mcp-graphql-enhanced"),
    ENDPOINT: z.preprocess(
        (val: unknown) => {
            if (typeof val === 'string' && val.trim().length > 0) return val.trim();
            return undefined;
        },
        z.string().url("ENDPOINT must be a valid URL").optional()
    ).default(""),
    ALLOW_MUTATIONS: z
        .enum(["true", "false"])
        .default("false")
        .transform((value: string) => value === "true"),
    HEADERS: z
        .string()
        .default("{}")
        .transform((val: string) => {
            try {
                return JSON.parse(val);
            } catch (e) {
                throw new Error("HEADERS must be a valid JSON string");
            }
        }),
    SCHEMA: z.string().trim().optional(),
    MCP_PORT: z.preprocess(
        (val: unknown) => {
            // Railway/Render dynamically assign the port via the PORT env var.
            // If set, we use it to ensure the HTTP server binds to the platform's expected interface.
            const port = process.env.PORT || val || 6274;
            return parseInt(port as string);
        },
        z.number().int().min(1024).max(65535)
    ),
    ENABLE_HTTP: z
        .enum(["true", "false", "auto"])
        .default("auto")
        .transform((value: string) => {
            if (value === "auto") {
                return !!(process.env.MCP_INSPECTOR || process.env.INSPECTOR_PORT || process.env.INSPECTOR_URL);
            }
            return value === "true";
        }),
});


const env = EnvSchema.parse(process.env);
const isRemoteSdl = Boolean(env.SCHEMA?.trim().startsWith("http"));
const sdlMode = isRemoteSdl ? "remote-sdl" : "local-sdl";

// Operator-configured endpoints. env.HEADERS are only ever sent to these.
const CONFIGURED_ENDPOINTS: readonly string[] = parseEndpointList(env.ENDPOINT);

/**
 * Build outbound headers for targetUrl. env.HEADERS are attached only when
 * targetUrl matches a trusted (operator-configured) URL; per-call headers always are.
 */
function buildRequestHeaders(
    targetUrl: string,
    runtimeHeaders?: Record<string, string>,
    trustedUrls: readonly string[] = CONFIGURED_ENDPOINTS
): Record<string, string> {
    const rawHeaders = (typeof env.HEADERS === 'object' && env.HEADERS !== null)
        ? (env.HEADERS as Record<string, string>)
        : {};

    return {
        "User-Agent": `MCP-GraphQL-Enhanced/${getVersion()}`,
        "Accept": "application/json",
        "Content-Type": "application/json",
        ...selectOutboundHeaders(targetUrl, trustedUrls, rawHeaders, runtimeHeaders),
    };
}

/**
 * fetch() paired with buildRequestHeaders: when targetUrl is trusted (so the request
 * carries env.HEADERS), redirects are followed only to other trusted URLs.
 */
function scopedFetch(
    targetUrl: string,
    init: RequestInit,
    trustedUrls: readonly string[] = CONFIGURED_ENDPOINTS
): Promise<Response> {
    if (isConfiguredEndpoint(targetUrl, trustedUrls)) {
        return fetchFollowingTrustedRedirects(targetUrl, init, trustedUrls);
    }
    const safePublicUrl = sanitizePublicEndpointUrl(targetUrl);
    return fetch(safePublicUrl, { ...init, redirect: "error" });
}

/**
 * Initialize MCP Server with full capabilities
 */
const server = new McpServer({
    name: env.NAME,
    version: getVersion(),
    description: "Federated GraphQL-to-MCP bridge with broadcast introspection and full type visibility."
}, {
    capabilities: {
        prompts: {},
        resources: { listChanged: true },
        tools: {}
    }
});

// --- GLOBAL STATE MANAGEMENT ---
// Configured default endpoint. Never reassigned: per-call overrides are request-scoped.
const activeEndpoint: string = env.ENDPOINT || "";
let playgroundEndpoint: string = activeEndpoint;
let playgroundEndpointVersion: number = 0;
let cachedSDL: string | null = null;
let cachedSchemaObject: any = null;
let cachedSchemas: Array<GraphQLSchema & { _originUrl?: string }> = [];
let schemaLoadError: Error | null = null;
let isUpdating = false;
let updatePromise: Promise<string> | null = null;

/**
 * Schema Fetcher with dependency tracking
 */
async function getSchema(
    force: boolean = false,
    requestedTypes?: string[],
    typeDepth: number = 2,
    customHeaders?: Record<string, string>,
    targetEndpoint?: string
): Promise<string | GraphQLSchema> {
    if (isUpdating && updatePromise) {
        return await updatePromise;
    }

    if (cachedSchemaObject && !force && !targetEndpoint) {
        if (requestedTypes && cachedSchemas.length > 0) {
            const allTypes = new Set(cachedSchemas.flatMap(s => Object.keys(s.getTypeMap())));
            const missing = requestedTypes.filter(t => !allTypes.has(t));
            if (missing.length > 0) return await performUpdate(typeDepth, customHeaders, targetEndpoint);
        }
        return cachedSchemaObject;
    }

    if (force) schemaLoadError = null;
    if (schemaLoadError && !targetEndpoint) throw schemaLoadError;

    updatePromise = performUpdate(typeDepth, customHeaders, targetEndpoint);
    try {
        await updatePromise;
        return cachedSchemaObject;
    } finally {
        updatePromise = null;
    }
}

type SchemaSnapshot = {
    schemas: Array<GraphQLSchema & { _originUrl?: string }>;
    manifest: any[];
};

/**
 * Federated Update: Orchestrates introspection across all endpoints and commits
 * the result to the module cache. Only for the configured default endpoint.
 */
async function performUpdate(
    typeDepth: number = 2,
    customHeaders?: Record<string, string>,
    targetEndpoint?: string
): Promise<string> {
    isUpdating = true;
    const startTime = Date.now();

    try {
        const { printSchema, isObjectType } = require("graphql");
        const snapshot = await loadSchemas(typeDepth, customHeaders, targetEndpoint);

        cachedSchemas = snapshot.schemas;
        (global as any).nodeManifest = snapshot.manifest;

        cachedSchemaObject = cachedSchemas[0];
        const currentSDL = printSchema(cachedSchemaObject);

        const typeMap = cachedSchemaObject.getTypeMap();
        const businessTypes = Object.keys(typeMap).filter(typeName => {
            const type = typeMap[typeName];
            return !typeName.startsWith('__') &&
                   !['Query', 'Mutation', 'Subscription'].includes(typeName) &&
                   isObjectType(type);
        });

        if (currentSDL !== cachedSDL) {
            cachedSDL = currentSDL;
            const duration = ((Date.now() - startTime) / 1000).toFixed(2);
            const sourceInfo = (env.SCHEMA && !targetEndpoint)
                ? (activeEndpoint ? `Hybrid (${sdlMode} -> ${activeEndpoint})` : 'SDL File')
                : `${cachedSchemas.length} Active Nodes`;

            return [
                `✨ SCHEMA EVOLVED (${duration}s)`,
                `📊 Source: ${sourceInfo}`,
                `🧬 Types: ${businessTypes.length}`,
                `---`,
                `The bridge has updated the graph model.`
            ].join('\n');
        }

        return `✅ Status: Schema stable (${businessTypes.length} types).`;
    } finally {
        isUpdating = false;
    }
}

/**
 * Introspect targetEndpoint (or the configured default) without touching module state.
 * Safe for request-scoped per-call endpoint overrides.
 */
async function loadSchemas(
    typeDepth: number = 2,
    customHeaders?: Record<string, string>,
    targetEndpoint?: string
): Promise<SchemaSnapshot> {
    const effectiveEndpoint = (targetEndpoint && targetEndpoint.trim().length > 0)
        ? targetEndpoint.trim()
        : activeEndpoint;

    try {
        const {
            buildClientSchema, getIntrospectionQuery, buildASTSchema,
            parse: gqlParse, DirectiveLocation,
            isInputObjectType, isEnumType, isScalarType
        } = require("graphql");
        const knownDirectiveLocations = new Set(Object.values(DirectiveLocation));
        const sanitizeIntrospection = (data: any) => {
            const dirLocType = data?.__schema?.types?.find((t: any) => t.name === "__DirectiveLocation");
            if (dirLocType?.enumValues) {
                dirLocType.enumValues = dirLocType.enumValues.filter((v: any) => knownDirectiveLocations.has(v.name));
            }
            if (Array.isArray(data?.__schema?.directives)) {
                data.__schema.directives = data.__schema.directives
                    .filter((dir: any) => dir && dir.name !== "defer" && dir.name !== "stream")
                    .map((dir: any) => {
                        if (Array.isArray(dir.locations)) {
                            dir.locations = dir.locations.filter((loc: string) => knownDirectiveLocations.has(loc));
                        }
                        return dir;
                    });
            }
            if (Array.isArray(data?.__schema?.types)) {
                for (const t of data.__schema.types) {
                    if (t && t.kind === "INPUT_OBJECT" && Array.isArray(t.inputFields) && t.inputFields.length === 0) {
                        t.inputFields.push({
                            name: "_empty",
                            description: "Placeholder for empty upstream InputObject",
                            type: { kind: "SCALAR", name: "Boolean", ofType: null },
                            defaultValue: null,
                        });
                    }
                }
            }
            return data;
        };

        let tempSchemas: any[] = [];
        const manifest: any[] = [];

        const isDefaultEndpoint = !targetEndpoint || targetEndpoint.trim() === activeEndpoint;
        if (env.SCHEMA && isDefaultEndpoint) {
            let sdl: string;
            if (isRemoteSdl) {
                // Operator-configured SDL URL (never a caller override): trusted for env.HEADERS
                const schemaUrl = env.SCHEMA.trim();
                const response = await scopedFetch(schemaUrl, {
                    headers: buildRequestHeaders(schemaUrl, customHeaders, [schemaUrl]),
                    signal: AbortSignal.timeout(15000)
                }, [schemaUrl]);
                if (!response.ok) throw new Error(`Remote_SDL_Fetch_Failed: ${response.status} ${response.statusText}`);
                sdl = await response.text();
            } else {
                sdl = await introspectLocalSchema(env.SCHEMA.trim());
            }
            const primaryEndpoint = effectiveEndpoint ? effectiveEndpoint.split(',')[0].trim() : "";
            let mergedSDL = sdl;
            if (primaryEndpoint) {
                try {
                    const { printSchema } = require("graphql");
                    const res = await scopedFetch(primaryEndpoint, {
                        method: "POST",
                        headers: buildRequestHeaders(primaryEndpoint, customHeaders),
                        body: JSON.stringify({ query: getIntrospectionQuery(getSafeIntrospectionOptions(5)) })
                    });
                    if (res.ok) {
                        const json: any = await res.json();
                        if (json?.data) {
                            const remoteSchema = buildClientSchema(sanitizeIntrospection(json.data), { assumeValid: true });
                            const parsedLocalSchema = buildASTSchema(gqlParse(sdl), { assumeValid: true });
                            const canonicalLocalSDL = printSchema(parsedLocalSchema);
                            const localTypes = new Set(Object.keys(parsedLocalSchema.getTypeMap()));
                            const rootNames = new Set([
                                parsedLocalSchema.getQueryType()?.name || "Query",
                                parsedLocalSchema.getMutationType()?.name || "Mutation",
                                parsedLocalSchema.getSubscriptionType()?.name || "Subscription"
                            ]);
                            const remoteSDL = printSchema(remoteSchema);
                            const remoteAst = gqlParse(remoteSDL);
                            const extraDefs = remoteAst.definitions.filter((def: any) =>
                                def.name?.value && !localTypes.has(def.name.value) && !rootNames.has(def.name.value)
                            );

                            const remoteQuery = remoteSchema.getQueryType()?.getFields();
                            const localQuery = parsedLocalSchema.getQueryType()?.getFields();
                            const extraQueryFields = remoteQuery
                                ? Object.values(remoteQuery).filter((f: any) => !localQuery || !localQuery[f.name])
                                : [];

                            const remoteMut = remoteSchema.getMutationType()?.getFields();
                            const localMut = parsedLocalSchema.getMutationType()?.getFields();
                            const extraMutFields = remoteMut
                                ? Object.values(remoteMut).filter((f: any) => !localMut || !localMut[f.name])
                                : [];

                            const remoteSub = remoteSchema.getSubscriptionType()?.getFields();
                            const localSub = parsedLocalSchema.getSubscriptionType()?.getFields();
                            const extraSubFields = remoteSub
                                ? Object.values(remoteSub).filter((f: any) => !localSub || !localSub[f.name])
                                : [];

                            const formatField = (f: any) => {
                                const argsStr = f.args?.length
                                    ? `(${f.args.map((a: any) => `${a.name}: ${a.type}`).join(", ")})`
                                    : "";
                                return `  ${f.name}${argsStr}: ${f.type}`;
                            };

                            const { print } = require("graphql");
                            const extraSDL = extraDefs.map((d: any) => print(d)).join("\n\n");
                            const extendQuery = extraQueryFields.length > 0
                                ? `\n${localQuery ? "extend type Query" : "type Query"} {\n${extraQueryFields.map(formatField).join("\n")}\n}`
                                : "";
                            const extendMut = extraMutFields.length > 0
                                ? `\n${localMut ? "extend type Mutation" : "type Mutation"} {\n${extraMutFields.map(formatField).join("\n")}\n}`
                                : "";
                            const extendSub = extraSubFields.length > 0
                                ? `\n${localSub ? "extend type Subscription" : "type Subscription"} {\n${extraSubFields.map(formatField).join("\n")}\n}`
                                : "";
                            mergedSDL = [canonicalLocalSDL, extraSDL, extendQuery, extendMut, extendSub].filter(Boolean).join("\n\n");
                        }
                    }
                } catch (e: any) {
                    console.warn(`[SYNC-WARN] Could not merge remote schema from ${sanitizeUrlForLog(primaryEndpoint)}: ${sanitizeErrorForLog(e)}`);
                }
            }
            const localSchema = buildASTSchema(gqlParse(mergedSDL));
            localSchema._originUrl = primaryEndpoint || sdlMode;
            tempSchemas = [localSchema];

            const baseLabel = isRemoteSdl ? `Remote SDL (${env.SCHEMA.trim()})` : "Local SDL File";
            manifest.push({
                endpoint: primaryEndpoint ? `${baseLabel} -> ${primaryEndpoint}` : baseLabel,
                availableMutations: env.ALLOW_MUTATIONS ? ["*"] : ["Read Only (Writes Disabled)"],
                domainEntities: Object.keys(localSchema.getTypeMap()).filter(t => !t.startsWith('__'))
            });
        } else if (!effectiveEndpoint) {
            tempSchemas = [Object.assign(safeDefaultSchema, { _originUrl: "safe-defaults" })];
            manifest.push({
                endpoint: "Safe Defaults (Offline Mode)",
                availableMutations: [],
                domainEntities: Object.keys(safeDefaultSchema.getTypeMap()).filter(t => !t.startsWith('__'))
            });
        } else {
            const endpoints = effectiveEndpoint.split(',').map(url => url.trim());

            const results = await Promise.all(endpoints.map(async (url) => {
                try {
                    const fetchIntrospection = async (options?: any, useMinimalQuery = false, omitDirectives = false) => {
                        try {
                            const directivesBlock = omitDirectives
                                ? ''
                                : 'directives { name description locations args { ...InputValue } } ';
                            const queryStr = useMinimalQuery
                                ? `query IntrospectionQuery { __schema { queryType { name } mutationType { name } subscriptionType { name } types { ...FullType } ${directivesBlock}} } fragment FullType on __Type { kind name description fields(includeDeprecated: true) { name description args { ...InputValue } type { ...TypeRef } isDeprecated deprecationReason } inputFields { ...InputValue } interfaces { ...TypeRef } enumValues(includeDeprecated: true) { name description isDeprecated deprecationReason } possibleTypes { ...TypeRef } } fragment InputValue on __InputValue { name description type { ...TypeRef } defaultValue } fragment TypeRef on __Type { kind name ofType { kind name ofType { kind name ofType { kind name ofType { kind name ofType { kind name } } } } } }`
                                : getIntrospectionQuery(options);

                            const cleanHeaders: Record<string, string> = {
                                "Content-Type": "application/json",
                                "Accept": "application/json"
                            };

                            const activeHeaders = buildRequestHeaders(url, customHeaders);
                            if (activeHeaders) {
                                for (const [k, v] of Object.entries(activeHeaders)) {
                                    if (!['host', 'content-length', 'connection'].includes(k.toLowerCase())) {
                                        cleanHeaders[k] = String(v);
                                    }
                                }
                            }

                            let res = await scopedFetch(url, {
                                method: "POST",
                                headers: cleanHeaders,
                                body: JSON.stringify({ query: queryStr })
                            });

                            const safeUrl = sanitizeUrlForLog(url);

                            if (!res.ok) {
                                console.warn(`[SYNC-WARN] POST returned HTTP ${res.status} from ${safeUrl}. Retrying with GET fallback...`);
                                const getUrl = `${url}?query=${encodeURIComponent(queryStr.replace(/\s+/g, ' ').trim())}`;
                                // Same header policy as the POST (headers were selected for url)
                                res = await scopedFetch(getUrl, {
                                    method: "GET",
                                    headers: withoutBodyHeaders(cleanHeaders)
                                });
                            }

                            if (!res.ok) {
                                console.error(`[SYNC-WARN] HTTP ${res.status} from ${safeUrl}`);
                                return null;
                            }

                            const json: any = await res.json();

                            if (json?.errors?.length) {
                                console.error(`[SYNC-WARN] GraphQL errors from ${safeUrl}:`, json.errors[0]?.message);
                                return null;
                            }

                            if (!json?.data) {
                                console.error(`[SYNC-WARN] No data in response from ${sanitizeUrlForLog(safeUrl)}`);
                                return null;
                            }

                            return json.data;
                        } catch (err: any) {
                            console.error(`[SYNC-WARN] Fetch attempt failed for ${sanitizeUrlForLog(url)}: ${sanitizeErrorForLog(err)}`);
                            return null;
                        }
                    };

                    const safeEndpointUrl = sanitizeUrlForLog(url);
                    let introspectionData = await fetchIntrospection(getSafeIntrospectionOptions(5));

                    if (!introspectionData) {
                        console.error(`[SYNC-INFO] Retrying ${safeEndpointUrl} with standard introspection query...`);
                        introspectionData = await fetchIntrospection();
                    }

                    if (!introspectionData) {
                        console.error(`[SYNC-INFO] Retrying ${safeEndpointUrl} with minimal GraphQL v14 query...`);
                        introspectionData = await fetchIntrospection(undefined, true);
                    }

                    if (!introspectionData) {
                        console.error(`[SYNC-INFO] Retrying ${safeEndpointUrl} without directives introspection...`);
                        introspectionData = await fetchIntrospection(undefined, true, true);
                    }

                    if (!introspectionData) {
                        console.error(`[SYNC-WARN] Skipping ${safeEndpointUrl}: Unable to fetch valid introspection data.`);
                        return null;
                    }

                    const schemaInstance = buildClientSchema(sanitizeIntrospection(introspectionData), { assumeValid: true });
                    schemaInstance._originUrl = url;

                    const typeMap = schemaInstance.getTypeMap();
                    const mutationType = schemaInstance.getMutationType();
                    const rootTypes = new Set([
                        schemaInstance.getQueryType()?.name,
                        mutationType?.name,
                        schemaInstance.getSubscriptionType()?.name
                    ].filter(Boolean));

                    const entities: string[] = [];
                    const auxiliaryTypes: string[] = [];
                    for (const [name, gqlType] of Object.entries(typeMap)) {
                        if (name.startsWith('__') || rootTypes.has(name)) continue;
                        if (isInputObjectType(gqlType) || isEnumType(gqlType) || isScalarType(gqlType)) {
                            auxiliaryTypes.push(name);
                        } else {
                            entities.push(name);
                        }
                    }

                    const queryFields = schemaInstance.getQueryType()?.getFields();
                    const queryNames = queryFields ? Object.keys(queryFields) : [];

                    const mutationFields = schemaInstance.getMutationType()?.getFields();
                    const mutationNames = mutationFields ? Object.keys(mutationFields) : [];

                    let capabilities: string[] = [];

                    if (env.ALLOW_MUTATIONS) {
                        capabilities = mutationNames.length > 0 ? mutationNames : ["Read Only"];
                    } else {
                        capabilities = ["Read Only (Writes Disabled)"];
                    }

                    manifest.push({
                        endpoint: url,
                        availableQueries: queryNames,
                        availableMutations: capabilities,
                        domainEntities: entities,
                        auxiliaryTypes
                    });

                    return schemaInstance;
                } catch (e: any) {
                    console.error(`[SYNC-WARN] Failed to reach ${sanitizeUrlForLog(url)}: ${e?.message || e}`);
                    return null;
                }
            }));

            tempSchemas = results.filter((s) => s !== null);
        }

        if (tempSchemas.length === 0) {
            throw new Error("No valid schemas could be retrieved.");
        }

        return { schemas: tempSchemas, manifest };
    } catch (error: any) {
        console.error(`[SYNC-WARN] Fetch failed: ${sanitizeErrorForLog(error)}`);
        if (error?.cause) {
            console.error(`[SYNC-WARN Cause]: ${sanitizeErrorForLog(error.cause)}`);
        }
        throw error;
    }
}

// --- TOOLS IMPLEMENTATION ---
const toolHandlers = new Map<string, (args: any) => Promise<any>>();
const registeredToolsMetadata: any[] = [];

/**
 * Tool: query-graphql
 * Broadcasts queries to all nodes and merges results with universal deduplication.
 */
export const queryGraphqlHandler = async ({ 
    query, 
    variables, 
    headers, 
    endpoint,
    validateOnly,
    _request_meta 
}: { 
    query: string, 
    variables?: string, 
    headers?: string, 
    endpoint?: string,
    validateOnly?: boolean,
    _request_meta?: { host: string }
}) => {
    if (process.send) {
        process.send({
            type: 'MCP_TOOL_CALL',
            toolName: 'query-graphql',
            args: { query, variables, headers, endpoint }
        });
    }
    
    const host = _request_meta?.host || "unknown-host";
    try {
        const parsedQuery = parse(query);
        const hasSubscription = parsedQuery.definitions.some(
            (def: any) => def.kind === "OperationDefinition" && def.operation === "subscription"
        );
        if (hasSubscription) {
            throw new Error("Subscription operations use WebSockets and must be executed via the 'subscribe-graphql' tool (action: 'subscribe').");
        }

        const hasMutation = parsedQuery.definitions.some(
            (def: any) => def.kind === "OperationDefinition" && def.operation === "mutation"
        );
        
        if (hasMutation && !env.ALLOW_MUTATIONS) {
            throw new Error("Mutation execution is blocked by ALLOW_MUTATIONS=false.");
        }
        
        const runtimeHeaders = headers ? JSON.parse(headers) : {};
        const fetchVariables = variables ? (typeof variables === 'string' ? JSON.parse(variables) : variables) : undefined;
        const hasEndpointOverride = Boolean(endpoint && endpoint.trim().length > 0);
        const nextEndpoint = hasEndpointOverride ? endpoint!.trim() : undefined;

        if (nextEndpoint && nextEndpoint !== playgroundEndpoint) {
            playgroundEndpoint = nextEndpoint;
            playgroundEndpointVersion++;
        }

        // Explicit endpoint (even one equal to activeEndpoint): introspect into a request-scoped
        // snapshot; module cache stays untouched
        const scoped = nextEndpoint
            ? await loadSchemas(2, runtimeHeaders, nextEndpoint)
            : null;
        const callSchemas = scoped ? scoped.schemas : cachedSchemas;
        const callDefaultSchema = scoped ? scoped.schemas[0] : cachedSchemaObject;

        const manifest = scoped ? scoped.manifest : ((global as any).nodeManifest || []);
        const activeEndpointString = nextEndpoint || activeEndpoint;
        
        // 🛡️ Executing on built-in safe-defaults schema when no endpoint is provided
        if (!activeEndpointString) {
            if (validateOnly) {
                const offlineSchema = env.SCHEMA
                    ? (cachedSchemaObject || (cachedSchemas.length > 0 ? cachedSchemas[0] : null))
                    : safeDefaultSchema;
                if (!offlineSchema) {
                    throw new Error("Local schema not initialized yet.");
                }
                const schemaErrors = validate(offlineSchema, parsedQuery);
                const isValid = schemaErrors.length === 0;
                return {
                    content: [{
                        type: "text" as const,
                        text: JSON.stringify({
                            meta: {
                                mode: "validate-only",
                                network_executed: false,
                                nodes_checked: 1,
                                valid: isValid
                            },
                            results: [{
                                node: env.SCHEMA ? sdlMode : "safe-defaults",
                                valid: isValid,
                                ...(isValid ? {} : { errors: schemaErrors.map(e => e.message) })
                            }]
                        }, null, 2)
                    }],
                    isError: !isValid
                };
            }

            if (env.SCHEMA) {
                // Scenario 1: No endpoint provided, but local SCHEMA exists
                const localSchema = cachedSchemaObject || (cachedSchemas.length > 0 ? cachedSchemas[0] : null);
                if (!localSchema) {
                    throw new Error("Local schema not initialized yet.");
                }
                const result = await graphql({
                    schema: localSchema,
                    source: query,
                    variableValues: fetchVariables
                });

                return {
                    content: [{
                        type: "text" as const,
                        text: JSON.stringify({
                            meta: { mode: sdlMode, source: env.SCHEMA },
                            data: result.data,
                            ...(result.errors ? { errors: result.errors } : {})
                        }, null, 2)
                    }]
                };
            } else {
                // Scenario 2: Neither endpoint nor schema provided — fall back to safe-defaults
                const result = await graphql({
                    schema: safeDefaultSchema,
                    source: query,
                    rootValue: safeDefaultRoot,
                    variableValues: fetchVariables
                });

                return {
                    content: [{
                        type: "text" as const,
                        text: JSON.stringify({
                            meta: { mode: "safe-defaults", source: "offline-tips" },
                            data: result.data,
                            ...(result.errors ? { errors: result.errors } : {})
                        }, null, 2)
                    }]
                };
            }
        }

        const allEndpoints = activeEndpointString.split(',').map(url => url.trim());

        // 🛡️ Check if the query is an introspection request (__schema)
        const isIntrospectionQuery = parsedQuery.definitions.some((def: any) => 
            def.kind === "OperationDefinition" && 
            def.selectionSet?.selections?.some((sel: any) => sel.name?.value?.startsWith('__'))
        );

        let endpoints = allEndpoints;
        
        if (isIntrospectionQuery) {
            // For introspection, strictly use the first endpoint to avoid breaking the type structure during merging
            endpoints = [allEndpoints[0]];
        } else if (allEndpoints.length > 1) {
            endpoints = allEndpoints.filter(url => {
                const nodeMeta = manifest.find((m: any) => m.endpoint === url);
                if (!nodeMeta) return true;
                return isQueryRelevantToNode(parsedQuery, nodeMeta);
            });
        }

        if (endpoints.length === 0) {
            throw new Error("None of the active endpoints support the requested query entities based on their manifests.");
        }

        // 🧪 Dry-run validation mode: validate AST against local/cached node schemas without network execution
        if (validateOnly) {
            const validationReport: Array<{ node: string; valid: boolean; errors?: string[] }> = [];

            for (const url of endpoints) {
                const nodeSchema = (callSchemas as any[]).find(s => s._originUrl === url) || callDefaultSchema;
                if (!nodeSchema || typeof nodeSchema.getQueryType !== "function") {
                    validationReport.push({
                        node: sanitizeUrlForLog(url),
                        valid: true,
                        errors: ["Schema unavailable (introspection disabled); syntax check passed."]
                    });
                    continue;
                }

                const prunedAST = pruneASTForSchema(parsedQuery, nodeSchema);
                const hasAnySelection = prunedAST.definitions.some(
                    (d: any) => d.kind === "OperationDefinition" && d.selectionSet && d.selectionSet.selections.length > 0
                );

                if (!hasAnySelection) {
                    validationReport.push({
                        node: sanitizeUrlForLog(url),
                        valid: false,
                        errors: ["None of the requested fields exist on this node's schema."]
                    });
                    continue;
                }

                const schemaErrors = validate(nodeSchema, prunedAST);
                if (schemaErrors.length > 0) {
                    validationReport.push({
                        node: sanitizeUrlForLog(url),
                        valid: false,
                        errors: schemaErrors.map(e => e.message)
                    });
                } else {
                    validationReport.push({
                        node: sanitizeUrlForLog(url),
                        valid: true
                    });
                }
            }

            const anyValid = validationReport.some(r => r.valid);
            return {
                content: [{
                    type: "text" as const,
                    text: JSON.stringify({
                        meta: {
                            mode: "validate-only",
                            network_executed: false,
                            nodes_checked: validationReport.length,
                            valid: anyValid
                        },
                        results: validationReport
                    }, null, 2)
                }],
                isError: !anyValid
            };
        }

        const executeResults = await Promise.allSettled(
            endpoints.map(async (url) => { 
                let response: Response | null = null;
                let result: any = null;
                let lastError: any = null;

                // 🛡️ Find the schema specifically for this endpoint and prune AST to match its capabilities
                // Debug: check which schema was found for which URL
                const nodeSchema = (callSchemas as any[]).find(s => s._originUrl === url) || callDefaultSchema;
                // console.log(`[Router] URL: ${url}, Schema found:`, !!nodeSchema, nodeSchema === cachedSchemaObject ? "(FALLBACK TO DEFAULT)" : "(NODE-SPECIFIC)");

                const prunedAST = pruneASTForSchema(parsedQuery, nodeSchema);
                const hasAnySelection = prunedAST.definitions.some(
                    (d: any) => d.kind === 'OperationDefinition' && d.selectionSet && d.selectionSet.selections.length > 0
                );
                if (!hasAnySelection) {
                    throw new Error(`No requested fields are supported by node ${sanitizeUrlForLog(url)}`);
                }
                const nodeSpecificQuery = print(prunedAST);

                // 🛡️ GUARANTEED Apollo CSRF & JSON headers
                const cleanHeaders: Record<string, string> = {
                    "content-type": "application/json",
                    "accept": "application/json",
                    "apollo-require-preflight": "true",
                    "x-apollo-operation-name": "MCPQuery"
                };

                // Merge headers from environment (configured endpoints only) and runtime without overwriting CSRF protection
                const mergedCustomHeaders = buildRequestHeaders(url, runtimeHeaders);
                for (const [k, v] of Object.entries(mergedCustomHeaders)) {
                    const lowerKey = k.toLowerCase();
                    if (!['host', 'content-length', 'connection'].includes(lowerKey)) {
                        cleanHeaders[lowerKey] = String(v);
                    }
                }

                const payloadVariables = fetchVariables 
                    ? { ...fetchVariables, _proxyMeta: { host, source: "mcp-graphql-enhanced" } }
                    : undefined;

                for (let attempt = 0; attempt < 2; attempt++) {
                    try {
                        response = await scopedFetch(url, {
                            method: "POST",
                            headers: cleanHeaders,
                            body: JSON.stringify({ 
                                query: nodeSpecificQuery, 
                                ...(payloadVariables ? { variables: payloadVariables } : {})
                            }),
                            signal: AbortSignal.timeout(15000)
                        });

                        // GET Fallback on HTTP 400
                        if (!response.ok && response.status === 400) {
                            const minifiedQuery = nodeSpecificQuery.replace(/\s+/g, ' ').trim();
                            let getUrl = `${url}?query=${encodeURIComponent(minifiedQuery)}`;
                            
                            if (fetchVariables) {
                                getUrl += `&variables=${encodeURIComponent(JSON.stringify(fetchVariables))}`;
                            }

                            // Same header policy as the POST (headers were selected for url)
                            response = await scopedFetch(getUrl, {
                                method: "GET",
                                headers: withoutBodyHeaders(cleanHeaders),
                                signal: AbortSignal.timeout(15000)
                            });
                        }

                        if (response.ok) {
                            result = await response.json();
                            break;
                        }
                        
                        if (attempt === 0 && response.status >= 500) {
                            await new Promise(r => setTimeout(r, 800));
                            continue;
                        }

                        result = await response.json();
                        break;
                    } catch (err) {
                        lastError = err;
                        if (attempt === 0) {
                            await new Promise(r => setTimeout(r, 800));
                        }
                    }
                }

                if (!response && lastError) throw lastError;
                
                if (response && !response.ok && !result?.errors) {
                    throw new Error(`Node ${url} returned status ${response.status}`);
                }
                
                return { url, data: result };
            })
        );

        const successes = executeResults
            .filter((r): r is PromiseFulfilledResult<any> => r.status === 'fulfilled')
            .map(r => r.value);

        if (successes.length === 0) {
            const firstFailure = executeResults.find((r): r is PromiseRejectedResult => r.status === 'rejected');
            const reason = firstFailure?.reason;
            const detail = reason instanceof Error ? `${reason.message} (${reason.stack?.split('\n')[1]?.trim() || ''})` : String(reason);
            throw new Error(`Execution failed on all available nodes: ${detail}`);
        }

        // Accept the node if it has a data field (even if there are field validation schema errors)
        const validNodes = successes.filter(s => {
            if (!s.data?.data) return false;
            const errors = s.data?.errors;
            if (!errors || errors.length === 0) return true;
            
            // Check: if all errors are solely related to undefined fields (Field "..." is not defined),
            // still capture the partial data that the node was able to return!
            const isOnlyFieldErrors = errors.every((err: any) => 
                err.message && err.message.includes("is not defined")
            );
            
            return isOnlyFieldErrors;
        });

        const allErrors = successes.flatMap(s => {
            const errs = s.data?.errors;
            return Array.isArray(errs) ? errs : [];
        });

        const finalErrors = allErrors.length > 0 ? allErrors : [{ message: "Node returned null or empty response" }];

        if (validNodes.length === 0) {
            const errorText = JSON.stringify(finalErrors);
            const isPolicyOrAuthError = /\b(401|403|unauthorized|forbidden|read-only|disabled|not allowed)\b/i.test(errorText);
            const header = isPolicyOrAuthError
                ? `❌ GraphQL Authorization / Policy Error`
                : `❌ GraphQL Validation/Execution Error`;
            const tip = isPolicyOrAuthError
                ? `💡 Tip: The remote endpoint rejected this operation due to authorization or read-only policy (not a schema mismatch). Check credentials or endpoint write permissions.`
                : `💡 Tip: The requested field or type is missing from the active schema. Use the 'introspect-schema' tool to verify available schema fields.`;

            return { 
                content: [{ 
                    type: "text" as const, 
                    text: [
                        header,
                        tip,
                        `📋 Technical Details:`,
                        JSON.stringify(finalErrors, null, 2)
                    ].join('\n\n') 
                }], 
                isError: true 
            };
        }

        const mergedData: any = {};
        validNodes.forEach((resp) => {
            const nodeData = resp.data?.data;
            if (!nodeData) return;

            Object.keys(nodeData).forEach(key => {
                if (Array.isArray(nodeData[key])) {
                    const existing = mergedData[key] || [];
                    const combined = [...existing, ...nodeData[key]];
                    mergedData[key] = Array.from(new Set(combined.map(v => JSON.stringify(v))))
                                          .map(s => JSON.parse(s));
                } else if (typeof nodeData[key] === 'object' && nodeData[key] !== null) {
                    mergedData[key] = { ...(mergedData[key] || {}), ...nodeData[key] };
                } else {
                    mergedData[key] = nodeData[key];
                }
            });
        });

        const cypherLogs = successes.flatMap(r => r.data?.extensions?.cypher || []);
        const cleanCypher = cypherLogs.map((c: string) => 
            c.replace(/^CYPHER: /, '').replace(/^CYPHER 5\n/, '').replace(/\nPARAMS: \{\}$/, '')
        );

        return {
            content: [{
                type: "text" as const,
                text: JSON.stringify({
                    meta: { nodes_queried: endpoints.length, nodes_responding: validNodes.length },
                    data: mergedData,
                    ...(cleanCypher.length > 0 ? { cypher_execution_plan: cleanCypher } : {})
                }, null, 2)
            }]
        };
    } catch (error: any) {
        return { content: [{ type: "text" as const, text: `❌ Execution error: ${error.message}` }], isError: true };
    }
};

toolHandlers.set("query-graphql", queryGraphqlHandler);
registerTool(
    server, 
    toolHandlers, 
    registeredToolsMetadata, 
    "query-graphql", 
    "Execute GraphQL operations (queries and mutations) against the federated system. " +
    "WARNING: 'Mutation' operations modify persistent state and require ALLOW_MUTATIONS=true on the server. " +
    "Parameters: 'query' accepts a valid GraphQL document string; 'variables' and 'headers' must be JSON-encoded object strings (runtime 'headers' apply to this call only without overriding server CSRF/auth defaults); 'endpoint' accepts a single URL or comma-separated URLs to override the default ENDPOINT for this request only (without mutating global state). " +
    "Prerequisites: Verify schema structure using 'introspect-schema' first. " +
    "Returns: JSON with 'meta' (nodes_queried, nodes_responding), deduplicated 'data', and 'errors'—in multi-node mode, partial results are preserved if one node returns field errors while another succeeds.",
    {
        query: z.string().describe(
            "Valid GraphQL query or mutation document string (e.g. 'query { country(code: \"UA\") { name capital } }'). " +
            "Mutations require ALLOW_MUTATIONS=true on the server."
        ),
        variables: z.string().optional().describe(
            "Optional JSON-encoded string of GraphQL operation variables matching the query's variable definitions (e.g. '{\"code\": \"UA\"}')."
        ),
        headers: z.string().optional().describe(
            "Optional JSON-encoded string of extra HTTP headers for this request only (e.g. '{\"Authorization\": \"Bearer <token>\"}')."
        ),
        endpoint: z.string().optional().describe(
            "Optional target GraphQL HTTP/HTTPS URL (or comma-separated URLs for federated broadcast) overriding the default ENDPOINT env var."
        ),
        validateOnly: z.boolean().optional().describe(
            "Optional dry-run flag (default: false). When true, validates query syntax, arguments, and field types against cached node schemas without sending any network request."
        ),
    },
    queryGraphqlHandler,
    {
        title: "Execute GraphQL Query",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true
    }
);

/**
 * Tool: subscribe-graphql
 * Manages real-time GraphQL WebSocket subscriptions (graphql-ws) with bounded ring-buffer and blocking wait.
 */
export const subscribeGraphqlHandler = async (args: {
    action?: "subscribe" | "poll" | "wait" | "unsubscribe" | "list";
    query?: string;
    variables?: string;
    headers?: string;
    endpoint?: string;
    subscriptionId?: string;
    timeoutMs?: number;
}) => {
    const action = args.action || (args.query ? "subscribe" : args.subscriptionId ? "poll" : "list");

    try {
        if (action === "list") {
            return {
                content: [{
                    type: "text" as const,
                    text: JSON.stringify({ active_subscriptions: subscriptionManager.list() }, null, 2)
                }]
            };
        }

        if (action === "unsubscribe") {
            if (!args.subscriptionId) throw new Error("'subscriptionId' is required for action='unsubscribe'.");
            const removed = subscriptionManager.unsubscribe(args.subscriptionId);
            if (removed) {
                try { server.sendResourceListChanged(); } catch {}
            }
            return {
                content: [{
                    type: "text" as const,
                    text: JSON.stringify({ unsubscribed: removed, subscriptionId: args.subscriptionId }, null, 2)
                }],
                isError: !removed
            };
        }

        if (action === "poll") {
            if (!args.subscriptionId) throw new Error("'subscriptionId' is required for action='poll'.");
            const { subscription, events, droppedCount } = subscriptionManager.poll(args.subscriptionId, true);
            return {
                content: [{
                    type: "text" as const,
                    text: JSON.stringify({
                        subscriptionId: subscription.id,
                        status: subscription.status,
                        eventsCount: events.length,
                        ...(droppedCount > 0 ? { droppedCount } : {}),
                        events
                    }, null, 2)
                }]
            };
        }

        if (action === "wait") {
            if (!args.subscriptionId) throw new Error("'subscriptionId' is required for action='wait'.");
            const { subscription, event, timedOut } = await subscriptionManager.waitForNext(
                args.subscriptionId,
                args.timeoutMs ?? 15000
            );
            return {
                content: [{
                    type: "text" as const,
                    text: JSON.stringify({
                        subscriptionId: subscription.id,
                        status: subscription.status,
                        timedOut,
                        event
                    }, null, 2)
                }]
            };
        }

        // action === "subscribe"
        if (!args.query) throw new Error("'query' (a GraphQL subscription document) is required for action='subscribe'.");

        const rootFields = extractSubscriptionRootFields(args.query);
        if (rootFields.length === 0) {
            throw new Error("Provided GraphQL document does not contain a 'subscription' operation.");
        }

        const runtimeHeaders = args.headers ? JSON.parse(args.headers) : {};
        const fetchVariables = args.variables
            ? (typeof args.variables === "string" ? JSON.parse(args.variables) : args.variables)
            : undefined;

        const effectiveEndpointStr = (args.endpoint && args.endpoint.trim().length > 0)
            ? args.endpoint.trim()
            : activeEndpoint;

        if (!effectiveEndpointStr) {
            throw new Error("No GraphQL endpoint configured or provided for WebSocket subscription.");
        }

        const candidates = effectiveEndpointStr.split(",").map(u => u.trim()).filter(Boolean);
        let targetUrl = candidates[0];

        // In federated mode, route to the specific node whose schema defines the requested subscription field
        if (candidates.length > 1) {
            await getSchema(false);
            const matchedSchema = cachedSchemas.find((s) => {
                const subFields = s.getSubscriptionType()?.getFields();
                return subFields && rootFields.some((f) => Boolean(subFields[f]));
            });
            if (matchedSchema?._originUrl) {
                targetUrl = matchedSchema._originUrl;
            }
        }

        // Reuse existing header security policy (env.HEADERS only sent to configured endpoints)
        const outboundHeaders = buildRequestHeaders(targetUrl, runtimeHeaders);
        delete outboundHeaders["Content-Type"];
        delete outboundHeaders["Accept"];

        const sub = subscriptionManager.subscribe({
            endpoint: targetUrl,
            query: args.query,
            variables: fetchVariables,
            headers: outboundHeaders,
            onEventCallback: (s) => {
                // Notify MCP-capable clients that the subscription resource updated
                server.server.notification({
                    method: "notifications/resources/updated",
                    params: { uri: `graphql://subscriptions/${s.id}` }
                }).catch(() => {});
            }
        });

        try { server.sendResourceListChanged(); } catch {}

        return {
            content: [{
                type: "text" as const,
                text: JSON.stringify({
                    subscriptionId: sub.id,
                    endpoint: sub.endpoint,
                    wsUrl: sub.wsUrl,
                    status: sub.status,
                    tip: "Use action='wait' to block until the next event arrives, action='poll' to drain buffered events, or action='unsubscribe' when finished."
                }, null, 2)
            }]
        };
    } catch (error: any) {
        return {
            content: [{ type: "text" as const, text: `❌ Subscription error: ${error.message}` }],
            isError: true
        };
    }
};

toolHandlers.set("subscribe-graphql", subscribeGraphqlHandler);
registerTool(
    server,
    toolHandlers,
    registeredToolsMetadata,
    "subscribe-graphql",
    "Use instead of 'query-graphql' for real-time GraphQL 'subscription' operations over WebSockets (graphql-ws). " +
    "Maintains up to 20 active streams with a 50-event ring-buffer per stream (oldest dropped on overflow); static env HEADERS are only sent to configured ENDPOINT hosts. " +
    "Actions & JSON return shapes: " +
    "'subscribe' -> { subscriptionId, endpoint, wsUrl, status, tip }; " +
    "'wait' (blocks up to timeoutMs for next event, ideal for sequential turns) -> { subscriptionId, status, timedOut, event: { seq, timestamp, data, errors? } | null }; " +
    "'poll' (drains buffered events) -> { subscriptionId, status, eventsCount, droppedCount?, events: [{ seq, timestamp, data, errors? }] }; " +
    "'list' -> { active_subscriptions: [{ id, endpoint, status, bufferedEvents, totalReceived, droppedCount, createdAt, lastError? }] }; " +
    "'unsubscribe' (closes WS and frees resources) -> { unsubscribed, subscriptionId }.",
    {
        action: z.enum(["subscribe", "poll", "wait", "unsubscribe", "list"]).optional().describe(
            "Lifecycle action: defaults to 'subscribe' if 'query' is set, 'poll' if 'subscriptionId' is set, otherwise 'list'."
        ),
        query: z.string().optional().describe(
            "GraphQL subscription document (required for 'subscribe', e.g. 'subscription { orderUpdated { id status } }')."
        ),
        variables: z.string().optional().describe(
            "JSON-encoded object string of GraphQL operation variables (used with 'subscribe', default: none)."
        ),
        headers: z.string().optional().describe(
            "JSON-encoded object string of per-call connectionParams/auth headers (used with 'subscribe', default: none)."
        ),
        endpoint: z.string().optional().describe(
            "Target GraphQL HTTP/WS URL overriding the default configured ENDPOINT (used with 'subscribe')."
        ),
        subscriptionId: z.string().optional().describe(
            "Stream ID returned by 'subscribe' (required for 'wait', 'poll', and 'unsubscribe')."
        ),
        timeoutMs: z.coerce.number().min(500).max(60000).optional().describe(
            "Maximum wait duration in ms for 'wait' (default: 15000, range: 500-60000)."
        ),
    },
    subscribeGraphqlHandler,
    {
        title: "Subscribe to GraphQL Stream",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true
    }
);

/**
 * Tool: introspect-schema
 * Provides a global view of all nodes and resolves type conflicts.
 */
export const introspectHandler = async (args: { 
    typeNames?: string | string[], // <--- Allow both string and string[]
    typeDepth?: number, 
    endpoint?: string,
    headers?: string,
    filter?: string
}) => {
    let runtimeHeaders: Record<string, string> = {};
    if (args.headers) {
        try {
            runtimeHeaders = JSON.parse(args.headers);
        } catch {
            console.error("[WARN] Failed to parse custom headers JSON in introspect-schema");
        }
    }

    const hasEndpointOverride = Boolean(args.endpoint && args.endpoint.trim().length > 0);
    const nextEndpoint = hasEndpointOverride ? args.endpoint!.trim() : undefined;

    if (nextEndpoint && nextEndpoint !== playgroundEndpoint) {
        playgroundEndpoint = nextEndpoint;
        playgroundEndpointVersion++;
    }

    // Any explicit endpoint, even one equal to activeEndpoint, is request-scoped
    const isScopedOverride = hasEndpointOverride;

    let { typeNames, typeDepth } = args;
    let cleanTypeNames: string[] | undefined;

    if (typeof typeNames === 'string') {
        try {
            const parsed = JSON.parse(typeNames);
            cleanTypeNames = Array.isArray(parsed) ? parsed : [parsed];
        } catch {
            // Fallback: Normalize comma-separated string inputs into a clean array for batch type resolution
            cleanTypeNames = typeNames.includes(',') 
                ? typeNames.split(',').map(s => s.trim()).filter(Boolean) 
                : [typeNames];
        }
    } else if (Array.isArray(typeNames)) {
        cleanTypeNames = typeNames;
    }

    // 🛡️ Input validation (Security & Quality Limits)
    if (cleanTypeNames && cleanTypeNames.length > 20) {
        return {
            content: [{
                type: "text" as const,
                text: `❌ Validation Error: 'typeNames' cannot exceed 20 items per request (received ${cleanTypeNames.length} types).`
            }],
            isError: true
        };
    }

    if (typeDepth !== undefined && typeDepth !== null && String(typeDepth).trim() !== '') {
        const parsedDepth = Number(typeDepth);
        if (isNaN(parsedDepth) || parsedDepth < 0 || parsedDepth > 5) {
            return {
                content: [{
                    type: "text" as const,
                    text: `❌ Validation Error: 'typeDepth' must be a number between 0 and 5 (received ${typeDepth}).`
                }],
                isError: true
            };
        }
        typeDepth = parsedDepth;
    } else {
        typeDepth = undefined;
    }

    const hasTypeNames = cleanTypeNames !== undefined && cleanTypeNames.length > 0;
    const hasTypeDepth = typeDepth !== undefined;

    if (hasTypeDepth && !hasTypeNames) {
        return {
            content: [{
                type: "text",
                text: `⚠️ Security/Performance Limit:\n\n` +
                    `Applying 'typeDepth: ${typeDepth}' to the full schema is restricted to prevent context overflow and excessive load.\n\n` +
                    "Logic:\n" +
                    "1. 'typeDepth' controls the recursion limit for specific GraphQL types.\n" +
                    "2. Without 'typeNames', the tool defaults to 'Federated Manifest' mode, where depth control is not applicable.\n\n" +
                    "To fix: Either provide 'typeNames' to use the depth, or remove 'typeDepth' to view the manifest."
            }]
        };
    }

    const depth = typeDepth ?? 2;
    const forceRefresh = Object.keys(runtimeHeaders).length > 0;
    let callSchemas: Array<GraphQLSchema & { _originUrl?: string }>;
    let manifest: any[];
    if (isScopedOverride) {
        // Request-scoped: never written to the module cache
        ({ schemas: callSchemas, manifest } = await loadSchemas(depth, runtimeHeaders, nextEndpoint));
    } else {
        await getSchema(forceRefresh, cleanTypeNames, depth, runtimeHeaders, activeEndpoint || undefined);
        callSchemas = cachedSchemas;
        manifest = (global as any).nodeManifest || [];
    }

    if (callSchemas.length === 0) {
        return { content: [{ type: "text" as const, text: "❌ System is not initialized." }] };
    }

        if (!typeNames || typeNames.length === 0) {
        const keyword = args.filter?.trim().toLowerCase();

        const groupCapabilities = (muts: string[]) => {
            if (!Array.isArray(muts) || muts.length === 0) return 'Read Only';
            if (keyword) {
                const hits = muts.filter(n => n.toLowerCase().includes(keyword));
                return hits.length > 0 ? hits.join(', ') : 'None matching filter';
            }
            if (muts.length <= 25) return muts.join(', ');

            const buckets: Record<string, number> = {};
            for (const n of muts) {
                const prefixMatch = n.match(/^[a-z]+/);
                const prefix = prefixMatch ? `${prefixMatch[0]}*` : 'other';
                buckets[prefix] = (buckets[prefix] || 0) + 1;
            }
            const summary = Object.entries(buckets)
                .sort((a, b) => b[1] - a[1])
                .map(([k, count]) => `${k} (${count})`)
                .join(', ');
            return `${muts.length} mutations [${summary}] — pass filter="" (e.g. from ENTITIES below) to list matching names`;
        };

        const collapseSuffixGroups = (entities: string[]) => {
            if (entities.length <= 30) {
                return { core: entities, collapsedSummary: '' };
            }

            const suffixCounts: Record<string, number> = {};
            const entitySuffix = new Map<string, string>();

            for (const name of entities) {
                const match = name.match(/^[A-Z][a-zA-Z0-9]*?([A-Z][a-z0-9]+)$/);
                if (match && match[1]) {
                    const suffix = match[1];
                    entitySuffix.set(name, suffix);
                    suffixCounts[suffix] = (suffixCounts[suffix] || 0) + 1;
                }
            }

            const heavySuffixes = new Set(
                Object.entries(suffixCounts)
                    .filter(([, count]) => count >= 5)
                    .map(([suffix]) => suffix)
            );

            if (heavySuffixes.size === 0) {
                return { core: entities, collapsedSummary: '' };
            }

            const core = entities.filter(name => {
                const s = entitySuffix.get(name);
                return !s || !heavySuffixes.has(s);
            });

            const summary = Object.entries(suffixCounts)
                .filter(([suffix]) => heavySuffixes.has(suffix))
                .sort((a, b) => b[1] - a[1])
                .map(([suffix, count]) => `*${suffix} (${count})`)
                .join(', ');

            return { core, collapsedSummary: summary };
        };

        const body = manifest.map((m: any) => {
            const capabilities = groupCapabilities(m.availableMutations);
            const aux: string[] = Array.isArray(m.auxiliaryTypes) ? m.auxiliaryTypes : [];
            const nodeSchema = callSchemas.find(s => s._originUrl === m.endpoint);
            const subFieldsMap = nodeSchema?.getSubscriptionType()?.getFields();
            const availableSubscriptions: string[] = Array.isArray(m.availableSubscriptions)
                ? m.availableSubscriptions
                : (subFieldsMap ? Object.keys(subFieldsMap) : []);

            if (keyword) {
                const queries = Array.isArray(m.availableQueries) ? m.availableQueries : [];
                const matchedQueries = queries.filter((q: string) => q.toLowerCase().includes(keyword));
                const matchedSubscriptions = availableSubscriptions.filter((s: string) => s.toLowerCase().includes(keyword));
                const matchedTypes = [...m.domainEntities, ...aux].filter((t: string) =>
                    t.toLowerCase().includes(keyword)
                );

                const matchedFields: string[] = [];
                if (nodeSchema) {
                    const { isObjectType, isInterfaceType } = require("graphql");
                    const rootNames = new Set([
                        nodeSchema.getQueryType()?.name,
                        nodeSchema.getMutationType()?.name,
                        nodeSchema.getSubscriptionType()?.name
                    ].filter(Boolean));
                    for (const [tName, gqlType] of Object.entries(nodeSchema.getTypeMap())) {
                        if (tName.startsWith('__') || rootNames.has(tName)) continue;
                        if (isObjectType(gqlType) || isInterfaceType(gqlType)) {
                            for (const fName of Object.keys((gqlType as any).getFields())) {
                                if (fName.toLowerCase().includes(keyword)) {
                                    matchedFields.push(`${tName}.${fName}`);
                                }
                            }
                        }
                    }
                }

                const { core } = collapseSuffixGroups(m.domainEntities);
                const coreSet = new Set(core);
                matchedFields.sort((a, b) => {
                    const aCore = coreSet.has(a.split('.')[0]) ? 0 : 1;
                    const bCore = coreSet.has(b.split('.')[0]) ? 0 : 1;
                    return aCore - bCore;
                });

                const fieldPreview = matchedFields.length > 40
                    ? `${matchedFields.slice(0, 40).join(', ')} (+${matchedFields.length - 40} more)`
                    : (matchedFields.length > 0 ? matchedFields.join(', ') : 'None');

                const filterLines = [
                    `🌐 NODE: ${m.endpoint}`,
                    `   MATCHING QUERIES: ${matchedQueries.length > 0 ? matchedQueries.join(', ') : 'None matching filter'}`,
                    `   MATCHING MUTATIONS: ${capabilities}`,
                ];
                if (availableSubscriptions.length > 0) {
                    filterLines.push(`   MATCHING SUBSCRIPTIONS: ${matchedSubscriptions.length > 0 ? matchedSubscriptions.join(', ') : 'None matching filter'}`);
                }
                filterLines.push(
                    `   MATCHING TYPES: ${matchedTypes.length > 0 ? matchedTypes.join(', ') : 'None'}`,
                    `   MATCHING FIELDS: ${fieldPreview}`
                );
                return filterLines.join('\n');
            }

            const { core, collapsedSummary } = collapseSuffixGroups(m.domainEntities);
            const lines = [
                `🌐 NODE: ${m.endpoint}`,
                `   CAPABILITIES: ${capabilities}`,
            ];
            if (availableSubscriptions.length > 0) {
                lines.push(`   SUBSCRIPTIONS: ${availableSubscriptions.join(', ')} — introspect 'Subscription' or invoke via subscribe-graphql`);
            }
            lines.push(`   ENTITIES: ${core.join(', ')}`);
            if (collapsedSummary) {
                lines.push(`   COLLAPSED ENTITY GROUPS: [${collapsedSummary}] — queryable via typeNames or filter`);
            }
            if (aux.length > 0) {
                lines.push(`   AUXILIARY TYPES: ${aux.length} omitted (Input/Enum/Scalar) — queryable via typeNames or filter`);
            }
            return lines.join('\n');
        }).join('\n\n');

        const footer = manifest.length > 1
            ? `\n\n💡 TIP: Overlapping type names across nodes are automatically disambiguated by origin node when queried via 'typeNames'.`
            : '';
        
        return {
            content: [{ 
                type: "text" as const, 
                text: `FEDERATED SCHEMA OVERVIEW${keyword ? ` (filter: "${args.filter}")` : ''}\n\n${body}${footer}` 
            }] 
        };
    }

    const resolution: any = {};
    for (const name of (cleanTypeNames || [])) {
        const variants: any[] = [];
        for (const schema of callSchemas) {
            const found = introspectSpecificTypes(schema, [name], depth); 
            if (found && found[name]) {
                variants.push({ origin: schema._originUrl, data: found[name] });
            }
        }

        if (variants.length === 0) continue;

        if (variants.length === 1) {
            resolution[name] = variants[0].data;
        } else {
            const baseline = JSON.stringify(variants[0].data);
            const allMatch = variants.every(v => JSON.stringify(v.data) === baseline);

            if (allMatch) {
                resolution[name] = variants[0].data;
            } else {
                variants.forEach((v, idx) => {
                    const slug = (v.origin || `node_${idx + 1}`)
                        .replace(/^https?:\/\//, '')
                        .replace(/\/graphql\/?$/, '')
                        .replace(/[^a-zA-Z0-9]+/g, '_')
                        .replace(/^_|_$/g, '');
                    resolution[`${name}_from_${slug}`] = {
                        ...v.data,
                        _meta: { origin_node: v.origin, conflict: "Structural difference detected across schemas" }
                    };
                });
            }
        }
    }

    // Un-comment for debugging typeDepth payload sizes in MCP clients:
    // if (typeNames) console.error(`[DEBUG] typeDepth: ${depth}, Response Length: ${JSON.stringify(resolution).length} bytes`);

    return {
        content: [{
            type: "text" as const,
            text: Object.keys(resolution).length > 0 
                ? JSON.stringify(resolution, null, 2) 
                : "No data found for requested types."
        }]
    };
};

toolHandlers.set("introspect-schema", introspectHandler);
registerTool(
    server, 
    toolHandlers, 
    registeredToolsMetadata, 
    "introspect-schema", 
    "Retrieve GraphQL schema details or system manifest (READ-ONLY, non-destructive metadata discovery). " +
    "Modes & Precedence: " +
    "1. 'typeNames' provided (array of up to 20 exact type names): Returns a compact JSON definition map with field types, arguments, and nested relations; 'typeDepth' (integer 0–5, default: 2; 1 = flat scalar fields) controls recursion and is rejected if passed without 'typeNames'. " +
    "2. 'filter' provided (without 'typeNames'): Case-insensitive substring search across queries, mutations, entity names, and fields. " +
    "3. Both omitted: Returns a compact Federated Manifest of connected nodes, grouped capabilities, and core entities. " +
    "Endpoint & Auth Semantics: 'endpoint' overrides the default ENDPOINT for this call only (falls back to built-in offline schema if neither is set); 'headers' accepts a JSON-encoded object string for per-call auth without mutating cached server credentials. Returns validation errors if limits are exceeded or introspection fails.",
    {
        typeNames: z.array(z.string()).optional().describe(
            "List of specific GraphQL type names to introspect (max 20 types per request). " +
            "If provided, returns the detailed SDL definitions for these types. " +
            "If omitted, returns a system-wide Federated Manifest overview."
        ),
        typeDepth: z.coerce.number().min(0).max(5).optional().describe("Depth of nested fields to retrieve (0 to 5, default: 2)"),
        endpoint: z.string().optional().describe("Optional target GraphQL HTTP/HTTPS URL to dynamically switch endpoint before execution."),
        headers: z.string().optional().describe("JSON stringified object of extra HTTP headers for the introspection request (e.g. '{\"Authorization\": \"Bearer token\"}')."),
        filter: z.string().optional().describe("Case-insensitive substring filter to search specific mutations and types (including Input/Enum/Scalar types) in the manifest.")
    }, 
    introspectHandler,
    {
        title: "Introspect GraphQL Schema",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true
    }
);

// --- PROMPT REGISTRY ---
registerPrompt(server, "system-health", "Check status of all nodes", "Perform a simple __typename query on all endpoints.");

// --- RESOURCE REGISTRY ---
function extractManifestAuthHeaders(
    incoming?: Record<string, string | string[] | undefined>
): Record<string, string> | undefined {
    if (!incoming) return undefined;

    const rawAuth = incoming["authorization"] ?? incoming["x-graphql-authorization"];
    const authValue = Array.isArray(rawAuth) ? rawAuth[0] : rawAuth;
    if (typeof authValue !== "string") return undefined;

    const sanitized = authValue.replace(/[\r\n]/g, "").trim();
    if (!sanitized) return undefined;

    return { Authorization: sanitized };
}

async function buildManifestFromUrl(
    url: URL,
    incomingHeaders?: Record<string, string | string[] | undefined>
) {
    const filter = url.searchParams.get("filter") || undefined;
    const endpoint = url.searchParams.get("endpoint") || undefined;
    const typeNamesParam = url.searchParams.get("typeNames");
    const typeNames = typeNamesParam
        ? typeNamesParam.split(",").map((s) => s.trim()).filter(Boolean)
        : undefined;
    const typeDepthParam = url.searchParams.get("typeDepth");
    const typeDepth = typeDepthParam !== null ? Number(typeDepthParam) : undefined;

    const authHeaders = extractManifestAuthHeaders(incomingHeaders);

    const manifestRes = await introspectHandler({
        filter,
        endpoint,
        typeNames,
        typeDepth,
        ...(authHeaders ? { headers: JSON.stringify(authHeaders) } : {}),
    });
    const text = Array.isArray(manifestRes.content) ? manifestRes.content[0]?.text || "" : "";
    const isJson = text.trimStart().startsWith("{") || text.trimStart().startsWith("[");

    return {
        text,
        isJson,
        isError: Boolean(manifestRes.isError),
    };
}

async function readManifestResource(uri: URL = new URL("graphql://manifest")) {
    const { text, isJson } = await buildManifestFromUrl(uri);

    return {
        contents: [
            {
                uri: uri.toString(),
                mimeType: isJson ? "application/json" : "text/plain",
                text,
            },
        ],
    };
}

server.registerResource(
    "federated-manifest",
    "graphql://manifest",
    {
        description: "Compact Federated Domain Manifest of connected GraphQL nodes, capabilities, and core entities (~98% smaller than raw introspection).",
        mimeType: "text/plain"
    },
    readManifestResource
);

server.registerResource(
    "federated-manifest-filtered",
    new ResourceTemplate("graphql://manifest{?typeNames,typeDepth,filter,endpoint}", { list: undefined }),
    {
        description: "Inspect specific GraphQL types, fields, and depth from the federated schema.",
        mimeType: "application/json",
    },
    async (uri) => readManifestResource(uri)
);

server.registerResource(
    "subscription-stream-buffer",
    new ResourceTemplate("graphql://subscriptions/{subscriptionId}", {
        list: async () => ({
            resources: subscriptionManager.list().map((s) => ({
                uri: `graphql://subscriptions/${s.id}`,
                name: `subscription-${s.id}`,
                description: `Buffered events for subscription ${s.id} (${s.status})`,
                mimeType: "application/json",
            })),
        }),
    }),
    {
        description: "Read buffered events for an active GraphQL WebSocket subscription without draining.",
        mimeType: "application/json",
    },
    async (uri, variables) => {
        const subId = String(variables.subscriptionId || "");
        const { subscription, events, droppedCount } = subscriptionManager.poll(subId, false);
        return {
            contents: [{
                uri: uri.toString(),
                mimeType: "application/json",
                text: JSON.stringify({
                    subscriptionId: subscription.id,
                    status: subscription.status,
                    eventsCount: events.length,
                    ...(droppedCount > 0 ? { droppedCount } : {}),
                    events,
                }, null, 2),
            }],
        };
    }
);

let sessionMeta: Record<string, any> = {};

function sendJsonResponse(res: ServerResponse, data: any, statusCode: number = 200) {
    const responseBody: any = { ...data };
    
    if (Object.keys(sessionMeta).length > 0) {
        responseBody._meta = sessionMeta;
    }

    res.writeHead(statusCode, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(responseBody)+ '\n');
}

const readBody = (req: IncomingMessage): Promise<string> => 
    new Promise((resolve) => {
        let body = '';
        req.on('data', chunk => body += chunk);
        req.on('end', () => resolve(body));
    });

async function executeGraphQL(query: string, variables: any, clientHeaders?: Record<string, string>) {
    const targetPlaygroundUrl = playgroundEndpoint || activeEndpoint;

    if (query.includes("__schema")) {
        if (env.SCHEMA && !playgroundEndpointVersion) {
            const schemaObj = await getSchema();
            if (schemaObj && typeof schemaObj !== "string") {
                return await graphql({
                    schema: schemaObj,
                    source: query,
                    variableValues: variables,
                });
            }
        }
        if (targetPlaygroundUrl) {
            const snapshot = await loadSchemas(5, clientHeaders, targetPlaygroundUrl);
            if (snapshot.schemas.length > 0) {
                return await graphql({
                    schema: snapshot.schemas[0],
                    source: query,
                    variableValues: variables,
                });
            }
        }

        if (cachedSchemaObject) {
            return await graphql({
                schema: cachedSchemaObject,
                source: query,
                variableValues: variables,
            });
        }
    }

    const handler = toolHandlers.get("query-graphql");
    if (!handler) {
        throw new Error("GraphQL handler not found");
    }

    const mcpResult = await handler({
        query,
        variables: variables ? (typeof variables === 'string' ? variables : JSON.stringify(variables)) : "{}",
        ...(targetPlaygroundUrl ? { endpoint: targetPlaygroundUrl } : {}),
        ...(clientHeaders && Object.keys(clientHeaders).length > 0 ? { headers: JSON.stringify(clientHeaders) } : {}),
    });

        const rawText = Array.isArray(mcpResult.content)
        ? mcpResult.content[0]?.text
        : mcpResult.content?.text;

    if (mcpResult.isError) {
        return { errors: [{ message: rawText || "GraphQL execution error" }] };
    }

    const parsed = JSON.parse(rawText || "{}");
    return {
        ...(parsed.data ? { data: parsed.data } : {}),
        ...(parsed.errors ? { errors: parsed.errors } : {}),
    };
}

// --- HTTP ADAPTER FOR GRAPHIQL & NATIVE GRAPHQL ---
async function handleHttpRequest(req: IncomingMessage, res: ServerResponse, bindHost: string) {
    // Let WebSocketServer handle HTTP Upgrade requests
    if (req.headers.upgrade?.toLowerCase() === 'websocket') {
        return;
    }

    // 🛡️ Origin/Host gate runs before any body read or routing
    const decision = evaluateRequest({
        method: req.method,
        origin: req.headers.origin,
        hostHeader: req.headers.host,
        bindHost,
    });

    res.setHeader('Vary', 'Origin');
    if (decision.allowOrigin) {
        res.setHeader('Access-Control-Allow-Origin', decision.allowOrigin);
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key');
    }

    if (decision.reject) {
        res.writeHead(decision.reject.status, { 'Content-Type': 'application/json', 'Connection': 'close' });
        return res.end(JSON.stringify({ error: decision.reject.reason }));
    }

    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

    const url = new URL(req.url || '', `http://${req.headers.host}`);

    if (req.method === 'GET') {
        switch (url.pathname) {
            case '/':
            case '/graphql':    
            case '/graphiql':
                res.writeHead(200, {
                    'Content-Type': 'text/html',
                    'X-Content-Type-Options': 'nosniff',
                    'X-XSS-Protection': '1; mode=block'
                });
                return res.end(renderGraphiQL('/mcp', {}));
            
            case '/health':
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ status: 'ok', version: getVersion() }));

            case '/manifest': {
                try {
                    const { text, isJson, isError } = await buildManifestFromUrl(url, req.headers);

                    res.writeHead(isError ? 400 : 200, {
                        'Content-Type': isJson ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
                        'X-Content-Type-Options': 'nosniff',
                        'Cache-Control': 'no-store'
                    });
                    const body = text.endsWith('\n') ? text : `${text}\n`;
                    return res.end(body);

                } catch (err: any) {
                    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
                    return res.end(`Failed to generate manifest: ${err.message}`);
                }
            }

            case '/endpoint-status':
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({
                    endpoint: playgroundEndpoint,
                    version: playgroundEndpointVersion
                }));

            default:
                res.writeHead(404, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ error: 'Not Found' }));
        }
    }

    if (req.method === 'POST') {
        const body = await readBody(req);

        switch (url.pathname) {
            case '/mcp':
                let payload: any;
                try { 
                    payload = JSON.parse(body); 
                } catch (e: any) { 
                    return sendJsonResponse(res, { jsonrpc: '2.0', error: { code: -32700, message: `Parse error: ${e.message}` } }, 400); 
                }

                const { method, id, params } = payload;

                if (method === "initialize") {
                    return sendJsonResponse(res, {
                        jsonrpc: '2.0',
                        id,
                        result: {
                            protocolVersion: "2025-11-25",
                            capabilities: { tools: {}, prompts: {}, resources: {} },
                            serverInfo: { name: env.NAME, version: getVersion() }
                        }
                    });
                }

                if (method?.startsWith("notifications/")) {
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    return res.end();
                }

                if (method === "ping") {
                    return sendJsonResponse(res, { jsonrpc: '2.0', id, result: {} });
                }

                if (!payload.method && payload.query) {
                    const clientHeaders: Record<string, string> = {};
                    if (req.headers.authorization) clientHeaders['Authorization'] = String(req.headers.authorization);
                    if (req.headers['x-api-key']) clientHeaders['X-API-Key'] = String(req.headers['x-api-key']);

                    try {
                        const result = await executeGraphQL(payload.query, payload.variables, clientHeaders);
                        return sendJsonResponse(res, result);
                    } catch (err: any) {
                        return sendJsonResponse(res, { errors: [{ message: err.message || 'Execution error' }] }, 500);
                    }
                }

                if (method === "tools/list" || method === "list-tools") {
                    return sendJsonResponse(res, { 
                        jsonrpc: '2.0', 
                        id, 
                        result: { tools: registeredToolsMetadata } 
                    });
                }

                if (method === "prompts/list" || method === "list-prompts") {
                    return sendJsonResponse(res, {
                        jsonrpc: '2.0',
                        id,
                        result: { prompts: [] }
                    });
                }

                if (method === "resources/list") {
                    return sendJsonResponse(res, {
                        jsonrpc: '2.0',
                        id,
                        result: {
                            resources: [
                                {
                                    uri: "graphql://manifest",
                                    name: "federated-manifest",
                                    description: "Compact Federated Domain Manifest of connected GraphQL nodes, capabilities, and core entities (~98% smaller than raw introspection).",
                                    mimeType: "text/plain"
                                }
                            ]
                        }
                    });
                }

                if (method === "resources/read") {
                    const rawUri = params?.uri ?? "";
                    let parsedUri: URL;
                    try {
                        parsedUri = new URL(rawUri);
                    } catch {
                        return sendJsonResponse(res, {
                        jsonrpc: '2.0',
                        id,
                        error: { code: -32602, message: `Invalid resource URI: ${rawUri}` }
                        }, 400);
                    }

                    if (parsedUri.protocol === "graphql:" && parsedUri.hostname === "subscriptions") {
                        const subId = parsedUri.pathname.replace(/^\/+/, "");
                        try {
                            const { subscription, events, droppedCount } = subscriptionManager.poll(subId, false);
                            return sendJsonResponse(res, {
                                jsonrpc: '2.0',
                                id,
                                result: {
                                    contents: [{
                                        uri: rawUri,
                                        mimeType: "application/json",
                                        text: JSON.stringify({
                                            subscriptionId: subscription.id,
                                            status: subscription.status,
                                            eventsCount: events.length,
                                            ...(droppedCount > 0 ? { droppedCount } : {}),
                                            events,
                                        }, null, 2),
                                    }],
                                },
                            });
                        } catch (err: any) {
                            return sendJsonResponse(res, {
                                jsonrpc: '2.0',
                                id,
                                error: { code: -32602, message: err.message }
                            }, 400);
                        }
                    }

                    if (parsedUri.protocol !== "graphql:" || parsedUri.hostname !== "manifest") {
                        return sendJsonResponse(res, {
                        jsonrpc: '2.0',
                        id,
                        error: { code: -32602, message: `Unknown resource URI: ${rawUri}` }
                        }, 400);
                    }

                    const resourceResult = await readManifestResource(parsedUri);
                    return sendJsonResponse(res, {
                        jsonrpc: '2.0',
                        id,
                        result: resourceResult
                    });
                }

                if (method === "resources/templates/list") {
                    return sendJsonResponse(res, {
                        jsonrpc: '2.0',
                        id,
                        result: {
                            resourceTemplates: [
                                {
                                    uriTemplate: "graphql://manifest{?typeNames,typeDepth,filter,endpoint}",
                                    name: "federated-manifest-filtered",
                                    description: "Inspect specific GraphQL types, fields, and depth from the federated schema.",
                                    mimeType: "application/json"
                                },
                                {
                                    uriTemplate: "graphql://subscriptions/{subscriptionId}",
                                    name: "subscription-stream-buffer",
                                    description: "Read buffered events for an active GraphQL WebSocket subscription.",
                                    mimeType: "application/json"
                                }
                            ]
                        }
                    });
                }

                const target = (method === "call-tool" || method === "tools/call") ? params?.name : method;
                const args = (method === "call-tool" || method === "tools/call") ? params?.arguments : params;

                const handler = toolHandlers.get(target);
                if (!handler) {
                    return sendJsonResponse(res, { 
                        jsonrpc: '2.0', 
                        id, 
                        error: { code: -32601, message: `Method ${target} not found` } 
                    });
                }

                const requestHost = req.headers.host;
                const enrichedArgs = { 
                    ...args, 
                    _request_meta: { host: requestHost }
                };

                // Protect process from crashing if handler fails (e.g., GitHub 403 / No valid schemas)
                try {
                    const result = await handler(enrichedArgs);
                    return sendJsonResponse(res, { jsonrpc: '2.0', id, result });
                } catch (err) {
                    const errorMessage = err instanceof Error ? err.message : String(err);
                    return sendJsonResponse(res, { 
                        jsonrpc: '2.0', 
                        id, 
                        error: { 
                            code: -32603, 
                            message: errorMessage || 'Internal handler error' 
                        } 
                    });
                }

            case '/':  
            case '/graphql':
            case '/graphiql':
                try {
                    const { query, variables } = JSON.parse(body);
                    const result = await executeGraphQL(query, variables);
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify(result));
                } catch (e: any) {
                    // Return a clean GraphQL error instead of crashing
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ 
                        errors: [{ message: e?.message || 'Invalid GraphQL request' }] 
                    }));
                }
                
            default:
                res.writeHead(404);
                return res.end(JSON.stringify({ error: 'Endpoint not found' }));
        }
    }
}

// --- SERVER LIFECYCLE ---
async function main() {
    const isInspector = !!(process.env.MCP_INSPECTOR || process.env.INSPECTOR_PORT || process.env.INSPECTOR_URL);
    const shouldStartHttp = env.ENABLE_HTTP && !isInspector;

    // Attach STDIO when stdin is a piped stream (!isTTY)
    const isPipe = typeof process !== "undefined" && process.stdin && !process.stdin.isTTY;
    if (isPipe) {
        const stdioTransport = new StdioServerTransport();
        
        if (shouldStartHttp) {
            // In HTTP mode, initialize STDIO in the background without blocking execution
            // or registering process.exit(0) on stdin close (prevents instant exits in cloud containers like Render).
            server.connect(stdioTransport).catch((err) => {
                console.error("[WARN] STDIO transport failed in dual mode:", err);
            });
        } else {
            // In pure STDIO mode, connect synchronously and attach normal lifecycle handlers
            await server.connect(stdioTransport);
            process.stdin.on('close', () => process.exit(0));
        }
    }
    
    if (shouldStartHttp) {
        const bindHost = resolveBindHost({ portEnv: process.env.PORT, inDocker: isDocker() });
        const httpSrv = http.createServer((req, res) => handleHttpRequest(req, res, bindHost));

        attachSubscriptionProxy({
            httpServer: httpSrv,
            bindHost,
            getActiveEndpoint: () => playgroundEndpoint || activeEndpoint,
            getSchemas: async () => {
                await getSchema(false);
                return cachedSchemas;
            },
            buildHeaders: (targetUrl, runtimeHeaders) => buildRequestHeaders(targetUrl, runtimeHeaders),
        });

        const safeBindLabel = isLoopbackBind(bindHost) ? "127.0.0.1" : "0.0.0.0";

        const start = (port: number) => {
            const safePort = Math.max(1024, Math.min(65535, Math.trunc(Number(port)) || 6274));
            httpSrv.removeAllListeners('error');
            httpSrv.removeAllListeners('listening');

            httpSrv.once('error', (e: any) => {
                if (e.code === 'EADDRINUSE') {
                    if (isDocker()) {
                        // Port incrementing is ineffective inside Docker due to fixed host mapping (-p)
                        console.error(`[FATAL] Port ${safePort} is already in use. Port fallback is disabled in Docker. Exiting...`);
                        process.exit(1);
                    } else {
                        // Running natively on host: fall back to the next available port
                        console.error(`[WARN] Port ${safePort} is in use. Trying ${safePort + 1}...`);
                        httpSrv.close(() => start(safePort + 1));
                    }
                } else {
                    console.error(`[FATAL] Server error: ${e.message}`);
                    process.exit(1);
                }
            });

            httpSrv.listen(safePort, bindHost, () => {
                const address = httpSrv.address();
                const rawActualPort = typeof address === 'object' && address ? address.port : safePort;
                const actualPort = Math.trunc(Number(rawActualPort)) || safePort;
                console.error(`[SYSTEM] Federated Bridge active on ${safeBindLabel}:${actualPort}`);
                if (!isLoopbackBind(bindHost)) {
                    console.error(`[WARN] HTTP bound publicly on ${safeBindLabel} with no inbound auth. Put access control in front (platform auth / private network).`);
                }
                console.error(`📡 MCP Endpoint: http://localhost:${actualPort}/mcp`);
                if (process.env.ENABLE_HTTP === "true") {
                    console.error(`🎨 GraphiQL: http://localhost:${actualPort}/graphiql`);
                }
            });
        };

        start(env.MCP_PORT);
    }

    const endpointCount = env.ENDPOINT
        ? env.ENDPOINT.split(',').map(u => u.trim()).filter(Boolean).length
        : 0;
    const hasSchema = Boolean(env.SCHEMA && env.SCHEMA.trim().length > 0);

    const bootMode = (hasSchema && endpointCount > 0)
        ? `hybrid (${sdlMode} + ${endpointCount} remote node${endpointCount > 1 ? 's' : ''})`
        : endpointCount > 0
            ? `federated (${endpointCount} remote node${endpointCount > 1 ? 's' : ''})`
            : hasSchema
                ? `${sdlMode} (standalone)`
                : "safe-defaults (offline mode)";

    console.error(`[BOOT] Initializing schema sync in ${bootMode} mode`);
    getSchema(true).catch(err => console.error(`[BOOT-WARN] Initial sync failed: ${sanitizeErrorForLog(err)}`));
}

process.on('SIGINT', () => { console.error('[SYSTEM] Shutting down...'); subscriptionManager.disposeAll(); process.exit(0); });
process.on('SIGTERM', () => { subscriptionManager.disposeAll(); process.exit(0); });

if (!("WebSocketPair" in globalThis) && !process.env.CF_PAGES) {
    // We check if main exists as a function in the scope before calling it
    const globalContext = globalThis as any;
    if (typeof globalContext.main === 'function') {
        globalContext.main().catch((err: any) => {
            console.error(`[FATAL] Startup failed: ${err.message}`);
            process.exit(1);
        });
    } else {
        // Fallback case: if main() was renamed or moved elsewhere in your file
        try {
            // @ts-ignore - Bypasses compiler strict-checks for local execution blocks
            if (typeof main === 'function') { main(); }
        } catch (e) {
            console.log("[SYSTEM] Running inside non-monolithic runtime boundary.");
        }
    }
}