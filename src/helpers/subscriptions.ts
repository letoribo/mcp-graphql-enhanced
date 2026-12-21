import http from "node:http";
import { createClient, Client } from "graphql-ws";
import { useServer } from "graphql-ws/use/ws";
import WebSocket, { WebSocketServer } from "ws";
import { parse, print, GraphQLError, OperationDefinitionNode, FieldNode, GraphQLSchema } from "graphql";
import { sanitizeUrlForLog, sanitizeErrorForLog } from "./endpoint-scope.js";
import { evaluateRequest } from "./http-guard.js";

export interface SubscriptionEvent {
    seq: number;
    timestamp: string;
    data: any;
    errors?: any[];
}

export interface ActiveSubscription {
    id: string;
    endpoint: string;
    wsUrl: string;
    query: string;
    variables?: Record<string, any>;
    createdAt: string;
    status: "connecting" | "active" | "closed" | "error";
    lastError?: string;
    buffer: SubscriptionEvent[];
    droppedCount: number;
    totalReceived: number;
    dispose: () => void;
    waiters: Array<(event: SubscriptionEvent | null) => void>;
}

const MAX_BUFFER_SIZE = 50;
const MAX_ACTIVE_SUBSCRIPTIONS = 20;

export function toWebSocketUrl(httpUrl: string): string {
    const u = new URL(httpUrl);
    if (u.protocol === "http:") u.protocol = "ws:";
    else if (u.protocol === "https:") u.protocol = "wss:";
    return u.toString();
}

export function extractSubscriptionRootFields(query: string): string[] {
    const ast = parse(query);
    const fields: string[] = [];
    for (const def of ast.definitions) {
        if (def.kind === "OperationDefinition" && (def as OperationDefinitionNode).operation === "subscription") {
            for (const sel of def.selectionSet.selections) {
                if (sel.kind === "Field") {
                    fields.push((sel as FieldNode).name.value);
                }
            }
        }
    }
    return fields;
}

class SubscriptionManager {
    private subs = new Map<string, ActiveSubscription>();
    private counter = 0;

    subscribe(params: {
        endpoint: string;
        query: string;
        variables?: Record<string, any>;
        headers?: Record<string, string>;
        onEventCallback?: (sub: ActiveSubscription, ev: SubscriptionEvent) => void;
    }): ActiveSubscription {
        if (this.subs.size >= MAX_ACTIVE_SUBSCRIPTIONS) {
            throw new Error(`Maximum active subscriptions limit (${MAX_ACTIVE_SUBSCRIPTIONS}) reached. Unsubscribe unused streams first.`);
        }

        const id = `sub_${++this.counter}_${Date.now().toString(36)}`;
        const wsUrl = toWebSocketUrl(params.endpoint);

        const client: Client = createClient({
            url: wsUrl,
            webSocketImpl: WebSocket,
            connectionParams: () => params.headers || {},
            retryAttempts: 3,
            shouldRetry: () => true,
        });

        const entry: ActiveSubscription = {
            id,
            endpoint: sanitizeUrlForLog(params.endpoint),
            wsUrl: sanitizeUrlForLog(wsUrl),
            query: params.query,
            variables: params.variables,
            createdAt: new Date().toISOString(),
            status: "connecting",
            buffer: [],
            droppedCount: 0,
            totalReceived: 0,
            waiters: [],
            dispose: () => {
                unsubscribeClient();
                client.dispose();
                entry.status = "closed";
                this.flushWaiters(entry, null);
            },
        };

        const unsubscribeClient = client.subscribe(
            {
                query: params.query,
                variables: params.variables,
            },
            {
                next: (result) => {
                    entry.status = "active";
                    const ev: SubscriptionEvent = {
                        seq: ++entry.totalReceived,
                        timestamp: new Date().toISOString(),
                        data: result.data ?? null,
                        ...(result.errors ? { errors: [...result.errors] } : {}),
                    };

                    if (entry.waiters.length > 0) {
                        const waiter = entry.waiters.shift()!;
                        waiter(ev);
                    } else {
                        if (entry.buffer.length >= MAX_BUFFER_SIZE) {
                            entry.buffer.shift();
                            entry.droppedCount++;
                        }
                        entry.buffer.push(ev);
                    }

                    if (params.onEventCallback) {
                        try {
                            params.onEventCallback(entry, ev);
                        } catch {
                            // Ignore notification errors
                        }
                    }
                },
                error: (err) => {
                    entry.status = "error";
                    entry.lastError = sanitizeErrorForLog(err);
                    this.flushWaiters(entry, null);
                },
                complete: () => {
                    entry.status = "closed";
                    this.flushWaiters(entry, null);
                },
            }
        );

        entry.status = "active";
        this.subs.set(id, entry);
        return entry;
    }

    private flushWaiters(entry: ActiveSubscription, value: SubscriptionEvent | null) {
        while (entry.waiters.length > 0) {
            const w = entry.waiters.shift()!;
            w(value);
        }
    }

    poll(id: string, clear: boolean = true): { subscription: ActiveSubscription; events: SubscriptionEvent[]; droppedCount: number } {
        const sub = this.subs.get(id);
        if (!sub) throw new Error(`Subscription '${id}' not found.`);

        const events = [...sub.buffer];
        const droppedCount = sub.droppedCount;
        if (clear) {
            sub.buffer = [];
            sub.droppedCount = 0;
        }
        return { subscription: sub, events, droppedCount };
    }

    async waitForNext(id: string, timeoutMs: number = 15000): Promise<{ subscription: ActiveSubscription; event: SubscriptionEvent | null; timedOut: boolean }> {
        const sub = this.subs.get(id);
        if (!sub) throw new Error(`Subscription '${id}' not found.`);

        // If buffer already has unread events, return the oldest immediately
        if (sub.buffer.length > 0) {
            const event = sub.buffer.shift()!;
            return { subscription: sub, event, timedOut: false };
        }

        if (sub.status === "closed" || sub.status === "error") {
            return { subscription: sub, event: null, timedOut: false };
        }

        const safeTimeout = Math.max(500, Math.min(60000, timeoutMs));

        return new Promise((resolve) => {
            const timer = setTimeout(() => {
                const idx = sub.waiters.indexOf(onEvent);
                if (idx !== -1) sub.waiters.splice(idx, 1);
                resolve({ subscription: sub, event: null, timedOut: true });
            }, safeTimeout);

            const onEvent = (ev: SubscriptionEvent | null) => {
                clearTimeout(timer);
                resolve({ subscription: sub, event: ev, timedOut: false });
            };

            sub.waiters.push(onEvent);
        });
    }

    unsubscribe(id: string): boolean {
        const sub = this.subs.get(id);
        if (!sub) return false;
        sub.dispose();
        this.subs.delete(id);
        return true;
    }

    list() {
        return Array.from(this.subs.values()).map((s) => ({
            id: s.id,
            endpoint: s.endpoint,
            status: s.status,
            bufferedEvents: s.buffer.length,
            totalReceived: s.totalReceived,
            droppedCount: s.droppedCount,
            createdAt: s.createdAt,
            ...(s.lastError ? { lastError: s.lastError } : {}),
        }));
    }

    disposeAll() {
        for (const sub of this.subs.values()) {
            try { sub.dispose(); } catch {}
        }
        this.subs.clear();
    }
}

export const subscriptionManager = new SubscriptionManager();

export function attachSubscriptionProxy(params: {
    httpServer: http.Server;
    bindHost: string;
    getActiveEndpoint: () => string;
    getSchemas: () => Promise<Array<GraphQLSchema & { _originUrl?: string }>>;
    buildHeaders: (targetUrl: string, runtimeHeaders?: Record<string, string>) => Record<string, string>;
}) {
    const wss = new WebSocketServer({
        server: params.httpServer,
        path: "/graphql",
        verifyClient: (info, done) => {
            const decision = evaluateRequest({
                method: "GET",
                origin: info.req.headers.origin,
                hostHeader: info.req.headers.host,
                bindHost: params.bindHost,
            });
            if (decision.reject) {
                console.error(`[WS-GUARD] Rejected connection: ${decision.reject.reason} (origin=${info.req.headers.origin}, host=${info.req.headers.host})`);
                done(false, decision.reject.status, decision.reject.reason);
                return;
            }
            done(true);
        },
    });

    useServer(
        {
            onError: (_ctx, _id, _payload, errors) => {
                console.error("[WS-SUB-ERROR]", errors);
            },
            onSubscribe: async (ctx, _id, payload) => {
                const schemas = await params.getSchemas();
                const schema = schemas[0];
                if (!schema) {
                    return [new GraphQLError("Schema not initialized")];
                }
                return {
                    schema,
                    document: parse(payload.query),
                    variableValues: payload.variables,
                    operationName: payload.operationName,
                    contextValue: { connectionParams: ctx.connectionParams },
                };
            },
            subscribe: async function* (args) {
                const rawQuery = print(args.document);
                const rootFields = extractSubscriptionRootFields(rawQuery);
                const endpointStr = params.getActiveEndpoint();
                if (!endpointStr) {
                    throw new Error("No active GraphQL endpoint configured for subscriptions.");
                }

                const candidates = endpointStr.split(",").map((u) => u.trim()).filter(Boolean);
                let targetUrl = candidates[0];

                if (candidates.length > 1 && rootFields.length > 0) {
                    const schemas = await params.getSchemas();
                    const matched = schemas.find((s) => {
                        const subFields = s.getSubscriptionType()?.getFields();
                        return subFields && rootFields.some((f) => Boolean(subFields[f]));
                    });
                    if (matched?._originUrl) {
                        targetUrl = matched._originUrl;
                    }
                }

                const connParams = ((args.contextValue as any)?.connectionParams || {}) as Record<string, any>;
                const runtimeHeaders: Record<string, string> = {};
                if (typeof connParams.Authorization === "string") runtimeHeaders["Authorization"] = connParams.Authorization;
                if (typeof connParams.authorization === "string") runtimeHeaders["Authorization"] = connParams.authorization;
                if (typeof connParams["X-API-Key"] === "string") runtimeHeaders["X-API-Key"] = connParams["X-API-Key"];

                const outboundHeaders = params.buildHeaders(targetUrl, runtimeHeaders);
                delete outboundHeaders["Content-Type"];
                delete outboundHeaders["Accept"];

                const wsUrl = toWebSocketUrl(targetUrl);
                const upstreamClient = createClient({
                    url: wsUrl,
                    webSocketImpl: WebSocket,
                    connectionParams: () => outboundHeaders,
                });

                const queue: Array<any> = [];
                let notify: (() => void) | null = null;
                let done = false;
                let streamError: any = null;

                const wake = () => {
                    if (notify) {
                        const fn = notify;
                        notify = null;
                        fn();
                    }
                };

                const unsub = upstreamClient.subscribe(
                    {
                        query: rawQuery,
                        variables: args.variableValues as Record<string, any> | undefined,
                        operationName: args.operationName ?? undefined,
                    },
                    {
                        next: (data) => {
                            queue.push(data);
                            wake();
                        },
                        error: (err) => {
                            streamError = err;
                            done = true;
                            wake();
                        },
                        complete: () => {
                            done = true;
                            wake();
                        },
                    }
                );

                try {
                    while (true) {
                        while (queue.length > 0) {
                            yield queue.shift()!;
                        }
                        if (streamError) throw streamError;
                        if (done) break;
                        await new Promise<void>((resolve) => {
                            notify = resolve;
                        });
                    }
                } finally {
                    unsub();
                    await upstreamClient.dispose();
                }
            },
        },
        wss
    );

    return wss;
}
