import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { WebSocketServer } from "ws";
import { useServer } from "graphql-ws/use/ws";
import { createClient } from "graphql-ws";
import WebSocket from "ws";
import { makeExecutableSchema } from "@graphql-tools/schema";
import {
    subscriptionManager,
    toWebSocketUrl,
    extractSubscriptionRootFields,
    attachSubscriptionProxy,
} from "./subscriptions.js";

test("toWebSocketUrl", () => {
    assert.equal(toWebSocketUrl("http://localhost:4000/graphql"), "ws://localhost:4000/graphql");
    assert.equal(toWebSocketUrl("https://localhost:4443/graphql"), "wss://localhost:4443/graphql");
});

test("extractSubscriptionRootFields", () => {
    assert.deepEqual(
        extractSubscriptionRootFields(`
            subscription OnEvents {
                orderUpdated(orderId: "ord_1") { status }
                systemStatusChanged { state }
            }
        `),
        ["orderUpdated", "systemStatusChanged"]
    );
    assert.deepEqual(extractSubscriptionRootFields("query { health }"), []);
});

test("subscriptionManager streams events, supports waitForNext, poll, ring-buffer cap, and unsubscribe", async () => {
    const emitter: { push?: (val: { msg: string; seq: number }) => void } = {};

    const schema = makeExecutableSchema({
        typeDefs: `
            type Query { ok: Boolean }
            type Ping { msg: String!, seq: Int! }
            type Subscription { ping: Ping! }
        `,
        resolvers: {
            Query: { ok: () => true },
            Subscription: {
                ping: {
                    subscribe: async function* () {
                        let i = 0;
                        while (true) {
                            const nextVal = await new Promise<{ msg: string; seq: number }>((res) => {
                                emitter.push = res;
                            });
                            yield { ping: { ...nextVal, seq: ++i } };
                        }
                    },
                },
            },
        },
    });

    const httpServer = http.createServer();
    const wss = new WebSocketServer({ server: httpServer, path: "/graphql" });
    const cleanup = useServer({ schema }, wss);
    await new Promise<void>((r) => httpServer.listen(0, "127.0.0.1", r));
    const port = (httpServer.address() as net.AddressInfo).port;
    const endpointUrl = `http://127.0.0.1:${port}/graphql`;

    try {
        const sub = subscriptionManager.subscribe({
            endpoint: endpointUrl,
            query: "subscription { ping { msg seq } }",
        });
        assert.equal(sub.status, "active");
        assert.equal(subscriptionManager.list().length, 1);

        await new Promise((r) => setTimeout(r, 50));
        assert.ok(emitter.push, "upstream subscription generator should be subscribed");

        emitter.push!({ msg: "first", seq: 0 });
        await new Promise((r) => setTimeout(r, 10));
        emitter.push!({ msg: "second", seq: 0 });
        await new Promise((r) => setTimeout(r, 50));

        const polled = subscriptionManager.poll(sub.id, true);
        assert.equal(polled.events.length, 2);
        assert.equal(polled.events[0].data.ping.msg, "first");
        assert.equal(polled.events[1].data.ping.msg, "second");

        setTimeout(() => emitter.push?.({ msg: "waited", seq: 0 }), 40);
        const waited = await subscriptionManager.waitForNext(sub.id, 2000);
        assert.equal(waited.timedOut, false);
        assert.equal(waited.event?.data.ping.msg, "waited");

        const timedOutRes = await subscriptionManager.waitForNext(sub.id, 500);
        assert.equal(timedOutRes.timedOut, true);
        assert.equal(timedOutRes.event, null);

        for (let k = 0; k < 55; k++) {
            emitter.push!({ msg: `burst_${k}`, seq: 0 });
            await new Promise((r) => setTimeout(r, 5));
        }
        await new Promise((r) => setTimeout(r, 50));
        const burstPoll = subscriptionManager.poll(sub.id, true);
        assert.equal(burstPoll.events.length, 50);
        assert.equal(burstPoll.droppedCount, 5);
        assert.equal(burstPoll.events[0].data.ping.msg, "burst_5");

        assert.equal(subscriptionManager.unsubscribe(sub.id), true);
        assert.equal(subscriptionManager.list().length, 0);
    } finally {
        subscriptionManager.disposeAll();
        await cleanup.dispose();
        wss.close();
        await new Promise<void>((r) => httpServer.close(() => r()));
    }
});

test("attachSubscriptionProxy forwards WebSocket subscriptions to upstream", async () => {
    const schema = makeExecutableSchema({
        typeDefs: `
            type Query { ok: Boolean }
            type Subscription { hello: String! }
        `,
        resolvers: {
            Query: { ok: () => true },
            Subscription: {
                hello: {
                    subscribe: async function* () {
                        yield { hello: "world-via-proxy" };
                    },
                },
            },
        },
    });

    const upstreamHttp = http.createServer();
    const upstreamWss = new WebSocketServer({ server: upstreamHttp, path: "/graphql" });
    const upstreamCleanup = useServer({ schema }, upstreamWss);
    await new Promise<void>((r) => upstreamHttp.listen(0, "127.0.0.1", r));
    const upstreamPort = (upstreamHttp.address() as net.AddressInfo).port;
    const upstreamUrl = `http://127.0.0.1:${upstreamPort}/graphql`;

    const proxyHttp = http.createServer();
    const proxyWss = attachSubscriptionProxy({
        httpServer: proxyHttp,
        bindHost: "127.0.0.1",
        getActiveEndpoint: () => upstreamUrl,
        getSchemas: async () => [Object.assign(schema, { _originUrl: upstreamUrl })],
        buildHeaders: () => ({}),
    });
    await new Promise<void>((r) => proxyHttp.listen(0, "127.0.0.1", r));
    const proxyPort = (proxyHttp.address() as net.AddressInfo).port;

    const client = createClient({
        url: `ws://127.0.0.1:${proxyPort}/graphql`,
        webSocketImpl: WebSocket,
    });

    try {
        const received = await new Promise<any>((resolve, reject) => {
            const unsub = client.subscribe(
                { query: "subscription { hello }" },
                {
                    next: (val) => {
                        unsub();
                        resolve(val);
                    },
                    error: reject,
                    complete: () => {},
                }
            );
        });
        assert.equal(received.data.hello, "world-via-proxy");
    } finally {
        await client.dispose();
        proxyWss.close();
        await new Promise<void>((r) => proxyHttp.close(() => r()));
        await upstreamCleanup.dispose();
        upstreamWss.close();
        await new Promise<void>((r) => upstreamHttp.close(() => r()));
    }
});
