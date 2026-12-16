const CDN_URLS = new Array(
  new Array("https:/", "cdn.jsdelivr.net", "npm", "graphql@17.1.0", "+esm").join("/"),
  new Array("https:/", "esm.sh", "graphql@17.1.0").join("/")
);

let graphqlMod;
for (const url of CDN_URLS) {
  try {
    graphqlMod = await import(url);
    break;
  } catch (e) {
    console.warn("CDN fallback from:", url, e);
  }
}

const {
  getIntrospectionQuery,
  buildClientSchema,
  printSchema,
  isObjectType,
  isInterfaceType,
  isInputObjectType,
  isEnumType,
  isScalarType,
  isUnionType
} = graphqlMod;

const PRESETS = {
  neo4j: new Array("https:/", "paradiddles-system.vercel.app", "api", "graphql").join("/"),
  countries: new Array("https:/", "countries.trevorblades.com", "graphql").join("/"),
  rickandmorty: new Array("https:/", "rickandmortyapi.com", "graphql").join("/"),
  spacex: new Array("https:/", "spacex-production.up.railway.app", "").join("/"),
  anilist: new Array("https:/", "graphql.anilist.co").join("/")
};

let currentSchema = null;
let manifestData = null;

const estTokens = (str) => Math.ceil(str.length / 4);

function updateConfigSnippet() {
  const ep = document.getElementById("endpoint").value.trim();
  const hdr = document.getElementById("headers").value.trim();
  const env = { ENDPOINT: ep };
  if (hdr && hdr !== "{}") env.HEADERS = hdr;
  document.getElementById("configOut").textContent = JSON.stringify({
    mcpServers: {
      "graphql-enhanced": {
        command: "npx",
        args: new Array("-y", "@letoribo/mcp-graphql-enhanced@latest"),
        env
      }
    }
  }, null, 2);
}

function collapseSuffixGroups(entities) {
  if (entities.length <= 30) return { core: entities, collapsedSummary: "" };
  const counts = {};
  const map = new Map();
  for (const name of entities) {
    const m = name.match(/^[A-Z][a-zA-Z0-9]*?([A-Z][a-z0-9]+)$/);
    if (m && m.at(1)) {
      map.set(name, m.at(1));
      counts[m.at(1)] = (counts[m.at(1)] || 0) + 1;
    }
  }
  const collapsed = new Set(
    Object.entries(counts)
      .filter((pair) => pair.at(1) >= 5)
      .map((pair) => pair.at(0))
  );
  if (collapsed.size === 0) return { core: entities, collapsedSummary: "" };
  return {
    core: entities.filter((n) => !map.has(n) || !collapsed.has(map.get(n))),
    collapsedSummary: Object.entries(counts)
      .filter((pair) => collapsed.has(pair.at(0)))
      .sort((a, b) => b.at(1) - a.at(1))
      .map((pair) => `*${pair.at(0)} (${pair.at(1)})`)
      .join(", ")
  };
}

function renderOutput() {
  if (!manifestData || !currentSchema) return "";
  const kw = document.getElementById("filterInput").value.trim().toLowerCase();
  const out = document.getElementById("manifestOut");

  if (kw) {
    const mq = manifestData.availableQueries.filter((q) => q.toLowerCase().includes(kw));
    const mm = manifestData.availableMutations.filter((m) => m.toLowerCase().includes(kw));
    const mt = manifestData.domainEntities
      .concat(manifestData.auxiliaryTypes)
      .filter((t) => t.toLowerCase().includes(kw));

    const rootNames = new Set(
      new Array(
        currentSchema.getQueryType()?.name,
        currentSchema.getMutationType()?.name,
        currentSchema.getSubscriptionType()?.name
      ).filter(Boolean)
    );

    const mf = new Array();
    for (const pair of Object.entries(currentSchema.getTypeMap())) {
      const tName = pair.at(0);
      const t = pair.at(1);
      if (tName.startsWith("__") || rootNames.has(tName)) continue;
      if (isObjectType(t) || isInterfaceType(t)) {
        for (const fName of Object.keys(t.getFields())) {
          if (fName.toLowerCase().includes(kw)) mf.push(`${tName}.${fName}`);
        }
      }
    }

    const { core } = collapseSuffixGroups(manifestData.domainEntities);
    const coreSet = new Set(core);
    mf.sort((a, b) => (coreSet.has(a.split(".").at(0)) ? 0 : 1) - (coreSet.has(b.split(".").at(0)) ? 0 : 1));

    const text = new Array(
      `FILTERED MANIFEST (filter: "${kw}")`,
      `MATCHING QUERIES: ${mq.join(", ") || "None"}`,
      `MATCHING MUTATIONS: ${mm.join(", ") || "None"}`,
      `MATCHING TYPES: ${mt.join(", ") || "None"}`,
      `MATCHING FIELDS: ${mf.slice(0, 40).join(", ") || "None"}`
    ).join("\n");
    out.textContent = text;
    return text;
  }

  const muts = manifestData.availableMutations;
  let capText = "Read Only";
  if (muts.length > 0) {
    if (muts.length <= 25) capText = muts.join(", ");
    else {
      const buckets = {};
      for (const m of muts) {
        const match = m.match(/^[a-z]+/);
        const p = match ? `${match.at(0)}*` : "other";
        buckets[p] = (buckets[p] || 0) + 1;
      }
      capText = `${muts.length} mutations (${Object.entries(buckets)
        .sort((a, b) => b.at(1) - a.at(1))
        .map((pair) => `${pair.at(0)}: ${pair.at(1)}`)
        .join(", ")})`;
    }
  }

  const { core, collapsedSummary } = collapseSuffixGroups(manifestData.domainEntities);
  const lines = new Array(
    `🌐 NODE: ${manifestData.endpoint}`,
    `   QUERIES (${manifestData.availableQueries.length}): ${manifestData.availableQueries.slice(0, 20).join(", ")}${manifestData.availableQueries.length > 20 ? "..." : ""}`,
    `   CAPABILITIES: ${capText}`,
    `   ENTITIES (${core.length}): ${core.join(", ")}`
  );
  if (collapsedSummary) lines.push(`   COLLAPSED ENTITY GROUPS: (${collapsedSummary})`);
  if (manifestData.auxiliaryTypes.length > 0) {
    lines.push(`   AUXILIARY TYPES: ${manifestData.auxiliaryTypes.length} omitted (Input/Enum/Scalar)`);
  }
  const text = lines.join("\n");
  out.textContent = text;
  return text;
}

function renderType() {
  if (!currentSchema) return;
  const name = document.getElementById("typeInput").value.trim();
  const out = document.getElementById("typeOut");
  const type = currentSchema.getType(name);
  if (!type) {
    out.textContent = name ? `Type "${name}" not found.` : "Enter a type name...";
    return;
  }
  const kind = isInterfaceType(type)
    ? "INTERFACE"
    : isObjectType(type)
      ? "OBJECT"
      : isInputObjectType(type)
        ? "INPUT_OBJECT"
        : isEnumType(type)
          ? "ENUM"
          : isUnionType(type)
            ? "UNION"
            : isScalarType(type)
              ? "SCALAR"
              : "TYPE";
  const entry = { kind };
  if (type.description) entry.description = type.description;
  if (isObjectType(type) || isInterfaceType(type) || isInputObjectType(type)) {
    entry.fields = {};
    for (const pair of Object.entries(type.getFields())) {
      const fName = pair.at(0);
      const f = pair.at(1);
      if (f.deprecationReason) continue;
      const fo = { type: f.type.toString() };
      if (f.description) fo.description = f.description;
      if (f.args?.length) fo.args = f.args.map((a) => ({ name: a.name, type: a.type.toString() }));
      entry.fields[fName] = fo;
    }
  } else if (isEnumType(type)) {
    entry.values = type.getValues().map((v) => v.name);
  } else if (isUnionType(type)) {
    entry.possibleTypes = type.getTypes().map((t) => t.name);
  }
  out.textContent = JSON.stringify({ [name]: entry }, null, 2);
}

async function runIntrospection() {
  const ep = document.getElementById("endpoint").value.trim();
  const out = document.getElementById("manifestOut");
  updateConfigSnippet();
  out.textContent = "Fetching introspection schema directly from " + ep + "...";
  try {
    const headers = {
      "Content-Type": "application/json",
      ...JSON.parse(document.getElementById("headers").value || "{}")
    };
    const res = await fetch(ep, {
      method: "POST",
      headers,
      body: JSON.stringify({ query: getIntrospectionQuery({ descriptions: true }) })
    });
    const json = await res.json();
    if (!json.data) throw new Error(json.errors?.at(0)?.message || "No introspection data returned");

    const rawStr = JSON.stringify(json.data);
    currentSchema = buildClientSchema(json.data, { assumeValid: true });
    const sdlStr = printSchema(currentSchema);

    const typeMap = currentSchema.getTypeMap();
    const rootNames = new Set(
      new Array(
        currentSchema.getQueryType()?.name,
        currentSchema.getMutationType()?.name,
        currentSchema.getSubscriptionType()?.name
      ).filter(Boolean)
    );

    const domainEntities = new Array();
    const auxiliaryTypes = new Array();

    for (const pair of Object.entries(typeMap)) {
      const name = pair.at(0);
      const t = pair.at(1);
      if (name.startsWith("__") || rootNames.has(name)) continue;
      if (isInputObjectType(t) || isEnumType(t) || isScalarType(t)) auxiliaryTypes.push(name);
      else domainEntities.push(name);
    }

    const qFields = currentSchema.getQueryType()?.getFields();
    const mFields = currentSchema.getMutationType()?.getFields();
    manifestData = {
      endpoint: ep,
      availableQueries: qFields ? Object.keys(qFields) : new Array(),
      availableMutations: mFields ? Object.keys(mFields) : new Array(),
      domainEntities,
      auxiliaryTypes
    };

    const overview = renderOutput();
    document.getElementById("metrics").style.display = "grid";
    const rTok = estTokens(rawStr);
    const sTok = estTokens(sdlStr);
    const mTok = estTokens(overview);
    document.getElementById("rawTokens").textContent = rTok.toLocaleString();
    document.getElementById("sdlTokens").textContent = sTok.toLocaleString();
    document.getElementById("manifestTokens").textContent = mTok.toLocaleString();
    document.getElementById("savingsPct").textContent = "-" + ((1 - mTok / rTok) * 100).toFixed(1) + "%";

    const { core } = collapseSuffixGroups(domainEntities);
    if (core.at(0)) {
      document.getElementById("typeInput").value = core.at(0);
      renderType();
    }
  } catch (err) {
    out.textContent = "❌ Error: " + err.message + "\n\nNote: Some endpoints block browser CORS or disable __schema introspection.";
  }
}

const endpointInput = document.getElementById("endpoint");

function syncActivePreset(currentUrl) {
  const normalized = (currentUrl || "").trim().replace(/\/+$/, "");
  document.querySelectorAll("button[data-preset]").forEach((btn) => {
    const key = btn.getAttribute("data-preset");
    const presetUrl = (PRESETS[key] || "").trim().replace(/\/+$/, "");
    btn.classList.toggle("active", Boolean(normalized) && normalized === presetUrl);
  });
}

endpointInput.addEventListener("input", () => syncActivePreset(endpointInput.value));

document.querySelectorAll("button[data-preset]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const key = btn.getAttribute("data-preset");
    if (PRESETS[key]) {
      endpointInput.value = PRESETS[key];
      syncActivePreset(endpointInput.value);
      runIntrospection();
    }
  });
});

document.getElementById("runBtn").addEventListener("click", runIntrospection);
document.getElementById("filterInput").addEventListener("input", renderOutput);
document.getElementById("typeInput").addEventListener("input", renderType);
document.getElementById("headers").addEventListener("input", updateConfigSnippet);
document.getElementById("copyBtn").addEventListener("click", () => {
  navigator.clipboard.writeText(document.getElementById("configOut").textContent);
  alert("Claude Desktop config copied!");
});

endpointInput.value = PRESETS.countries;
syncActivePreset(endpointInput.value);
updateConfigSnippet();
runIntrospection();
