/**
 * Renders the GraphiQL IDE template with visible headers
 * @param endpoint The GraphQL API endpoint to connect to
 * @param headers Optional default headers to inject into the editor
 */
export function renderGraphiQL(endpoint: string, headers: object = {}): string {
    // Stringify headers for the injection into the script
    const stringifiedHeaders = JSON.stringify(headers, null, 2);
    
    return `
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>GraphiQL Explorer | Surgical MCP</title>
    <link href="https://unpkg.com/graphiql@3.8.2/graphiql.min.css" rel="stylesheet" />
    <style>
        body { 
            margin: 0; 
            height: 100vh; 
            width: 100vw; 
            overflow: hidden; 
            background: #0b1016; 
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        }
        #graphiql { height: 100vh; }
        .loading-screen { 
            color: white; 
            display: flex; 
            justify-content: center; 
            align-items: center; 
            height: 100%; 
            font-size: 1.2rem;
        }
    </style>
</head>
<body>
    <div id="graphiql">
        <div class="loading-screen">Initializing Surgical GraphiQL...</div>
    </div>

    <script src="https://unpkg.com/react@18.2.0/umd/react.production.min.js" crossorigin referrerpolicy="no-referrer"></script>
    <script src="https://unpkg.com/react-dom@18.2.0/umd/react-dom.production.min.js" crossorigin referrerpolicy="no-referrer"></script>
    <script src="https://unpkg.com/graphiql@3.8.2/graphiql.min.js" crossorigin referrerpolicy="no-referrer"></script>

    <script>
        window.addEventListener('load', function() {
            if (typeof GraphiQL !== 'undefined') {
                const stripDirectivesFromIntrospection = (query) => {
                    const idx = query.indexOf('directives');
                    if (idx === -1) return query;
                    const braceStart = query.indexOf('{', idx);
                    if (braceStart === -1) return query;
                    let depth = 0;
                    let end = braceStart;
                    for (; end < query.length; end++) {
                        if (query[end] === '{') depth++;
                        else if (query[end] === '}') {
                            depth--;
                            if (depth === 0) { end++; break; }
                        }
                    }
                    return query.slice(0, idx) + query.slice(end);
                };

                const sanitizeIntrospection = (payload) => {
                    const types = payload?.data?.__schema?.types;
                    if (!Array.isArray(types)) return payload;
                    for (const t of types) {
                        if (t && t.kind === 'INPUT_OBJECT' && Array.isArray(t.inputFields) && t.inputFields.length === 0) {
                            t.inputFields.push({
                                name: '_empty',
                                description: 'Placeholder for empty upstream InputObject',
                                type: { kind: 'SCALAR', name: 'Boolean', ofType: null },
                                defaultValue: null
                            });
                        }
                    }
                    return payload;
                };

                const resilientFetcher = async (url, options) => {
                    const res = await window.fetch(url, options);
                    if (options && typeof options.body === 'string' && options.body.includes('IntrospectionQuery')) {
                        try {
                            const json = await res.clone().json();
                            if (json && json.errors && !json.data) {
                                const parsed = JSON.parse(options.body);
                                parsed.query = stripDirectivesFromIntrospection(parsed.query);
                                const retryRes = await window.fetch(url, {
                                    ...options,
                                    body: JSON.stringify(parsed)
                                });
                                const retryJson = await retryRes.json();
                                if (retryJson && retryJson.data && retryJson.data.__schema && !retryJson.data.__schema.directives) {
                                    retryJson.data.__schema.directives = [];
                                }
                                sanitizeIntrospection(retryJson);
                                return new Response(JSON.stringify(retryJson), {
                                    status: retryRes.status,
                                    statusText: retryRes.statusText,
                                    headers: retryRes.headers
                                });
                            }
                            if (json && json.data && json.data.__schema) {
                                sanitizeIntrospection(json);
                                return new Response(JSON.stringify(json), {
                                    status: res.status,
                                    statusText: res.statusText,
                                    headers: res.headers
                                });
                            }
                        } catch (_) {}
                    }
                    return res;
                };

                const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
                const subscriptionUrl = wsProtocol + '//' + window.location.host + '/graphql';

                const fetcher = GraphiQL.createFetcher({ 
                    url: '${endpoint}',
                    subscriptionUrl: subscriptionUrl,
                    fetch: resilientFetcher
                });
                
                const root = ReactDOM.createRoot(document.getElementById('graphiql'));
                root.render(
                    React.createElement(GraphiQL, { 
                        fetcher: fetcher,
                        headerEditorEnabled: true,
                        shouldPersistHeaders: true,
                        // This makes the headers visible in the UI tab
                        defaultHeaders: \`${stringifiedHeaders}\`,
                        theme: 'dark',
                        defaultEditorToolsVisibility: true
                    })
                );

                // Auto-reload when the active endpoint changes via MCP tool calls
                let lastEndpointVersion = null;
                setInterval(async function() {
                    try {
                        const res = await fetch('/endpoint-status');
                        if (!res.ok) return;
                        const data = await res.json();
                        if (lastEndpointVersion === null) {
                            lastEndpointVersion = data.version;
                        } else if (data.version !== lastEndpointVersion) {
                            window.location.reload();
                        }
                    } catch (_) {}
                }, 1500);
            } else {
                document.getElementById('graphiql').innerHTML = 
                    '<div class="loading-screen" style="color: #ff4d4d">Error: GraphiQL SDK failed to load.</div>';
            }
        });
    </script>
</body>
</html>`;
}
