import {
  GraphQLSchema,
  isObjectType,
  isInterfaceType,
  isInputObjectType,
  isEnumType,
  isUnionType,
  isScalarType,
} from "graphql";
import { readFile } from "node:fs/promises";

/**
 * Introspect a local GraphQL schema file
 */
export async function introspectLocalSchema(path: string) {
  return await readFile(path, "utf8");
}

/**
 * Extract and filter specific types or root fields from a GraphQL schema.
 * This prevents "No result received" errors by only sending the requested 
 * parts of the graph to the agent, maintaining a stable context window.
 */

export function introspectSpecificTypes(schema: GraphQLSchema, typeNames: string[], depth: number = 2) {
  const result: Record<string, any> = {};
  
  // Cache root field maps to avoid repeated lookups during the loop
  const queryType = schema.getQueryType();
  const queryFields = queryType ? queryType.getFields() : {};
  const mutationType = schema.getMutationType();
  const mutationFields = mutationType ? mutationType.getFields() : {};

    function unwrapType(type: any): any {
    let current = type;
    while (current && current.ofType) {
      current = current.ofType;
    }
    return current;
  }

  function resolveField(type: any, currentDepth: number): any {
    const namedType = unwrapType(type);
    
    if (!namedType || isScalarType(namedType) || isEnumType(namedType) || currentDepth >= depth) {
      return type.toString();
    }

    if (isObjectType(namedType) || isInterfaceType(namedType)) {
      const fields = namedType.getFields();
      const resolvedFields: any = {};
      
      for (const [name, field] of Object.entries(fields)) {
        if (field.deprecationReason) continue;
        const typeStr = field.type.toString();
        const nested = resolveField(field.type, currentDepth + 1);
        resolvedFields[name] = typeof nested === "object" && nested !== null
          ? { type: typeStr, fields: nested }
          : { type: typeStr };
      }
      return resolvedFields;
    }
    return type.toString();
  }

  function formatArgs(args: readonly any[]) {
    return args
      .filter(arg => !arg.deprecationReason)
      .map(arg => {
        const formatted: any = {
          name: arg.name,
          type: arg.type.toString(),
        };
        if (arg.description) formatted.description = arg.description;
        return formatted;
      });
  }
  
  for (const name of typeNames) {
    // --- ROOT FIELD RESOLUTION ---
    const rootField = queryFields[name] || mutationFields[name];
    
    if (rootField) {
      const entry: any = {
        kind: queryFields[name] ? "QUERY_FIELD" : "MUTATION_FIELD",
        type: rootField.type.toString(),
      };
      if (rootField.description) entry.description = rootField.description;
      const args = formatArgs(rootField.args || []);
      if (args.length > 0) entry.args = args;
      const nested = resolveField(rootField.type, 1);
      if (typeof nested === "object" && nested !== null) entry.nested = nested;

      result[name] = entry;
      continue;
    }

    // --- NAMED TYPE RESOLUTION ---
    const type = schema.getType(name);
    if (!type) continue;

    if (isObjectType(type) || isInterfaceType(type)) {
      const fields = type.getFields();

      const fieldEntries = Object.entries(fields)
        .filter(([, field]: any) => !field.deprecationReason)
        .map(([fieldName, field]: any) => {
          const fieldObj: any = {
            type: field.type?.toString() || "unknown",
          };
          if (field.description) fieldObj.description = field.description;
          const args = formatArgs(field.args || []);
          if (args.length > 0) fieldObj.args = args;
          const nested = resolveField(field.type, 1);
          if (typeof nested === "object" && nested !== null) fieldObj.nested = nested;
          return [fieldName, fieldObj];
        });

      const entry: any = {
        kind: isInterfaceType(type) ? "INTERFACE" : "OBJECT",
      };
      if (type.description) entry.description = type.description;
      entry.fields = Object.fromEntries(fieldEntries);
      result[name] = entry;
    } else if (isInputObjectType(type)) {
      const entry: any = { kind: "INPUT_OBJECT" };
      if (type.description) entry.description = type.description;
      entry.fields = Object.fromEntries(
        Object.entries(type.getFields()).map(([fieldName, field]) => {
          const f: any = { type: field.type.toString() };
          if (field.description) f.description = field.description;
          return [fieldName, f];
        })
      );
      result[name] = entry;
    } else if (isEnumType(type)) {
      const entry: any = { kind: "ENUM" };
      if (type.description) entry.description = type.description;
      entry.values = type.getValues().map(v => {
        const val: any = { name: v.name };
        if (v.description) val.description = v.description;
        return val;
      });
      result[name] = entry;
    } else if (isUnionType(type)) {
      const entry: any = { kind: "UNION" };
      if (type.description) entry.description = type.description;
      entry.possibleTypes = type.getTypes().map(t => t.name);
      result[name] = entry;
    } else if (isScalarType(type)) {
      const entry: any = { kind: "SCALAR" };
      if (type.description) entry.description = type.description;
      result[name] = entry;
    } else {
      const entry: any = { kind: "OBJECT" };
      if ((type as any).description) entry.description = (type as any).description;
      entry.fields = Object.fromEntries(
        Object.entries((type as any).getFields?.() || {}).map(([fieldName, field]: any) => [
          fieldName,
          { type: field.type.toString() }
        ])
      );
      result[name] = entry;
    }
  }

  return result;
}

export function getSafeIntrospectionOptions(_depth: number = 2) {
  return {
    descriptions: true,
    directiveIsRepeatable: false,
    inputValueDeprecation: false,
    schemaDescription: false,
    specifiedByUrl: false,
  };
}