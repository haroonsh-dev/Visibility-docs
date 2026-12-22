import { NextRequest, NextResponse } from "next/server";
import { getServerApiBase } from "@/lib/serverApiBase";
import { getRequestErrorMessage, API_UNAVAILABLE_MESSAGE } from "@/lib/apiErrors";

const GATEWAY_FETCH_MS = 75_000;

class GatewayTimeoutError extends Error {
    constructor() {
        super("The server is taking too long to respond (it may be waking up). Please try again in a moment.");
        this.name = "GatewayTimeoutError";
    }
}

async function fetchGateway(url: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), GATEWAY_FETCH_MS);
    try {
        return await fetch(url, { ...init, signal: controller.signal });
    } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
            throw new GatewayTimeoutError();
        }
        throw error;
    } finally {
        clearTimeout(timer);
    }
}

export async function POST(req: NextRequest) {
    try {
        const body = await req.json();
        const apiBase = getServerApiBase();
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        const forwardedFor = req.headers.get("x-forwarded-for");
        if (forwardedFor) headers["x-forwarded-for"] = forwardedFor;

        const res = await fetchGateway(`${apiBase}/auth/login`, {
            method: "POST",
            headers,
            body: JSON.stringify({
                identifier: body.email || body.identifier || body.username,
                password: body.password,
            }),
        });

        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            const gatewayDown = res.status === 502 || res.status === 503 || res.status === 504;
            return NextResponse.json(
                {
                    error: gatewayDown
                        ? API_UNAVAILABLE_MESSAGE
                        : data.message || data.error || "Login failed",
                },
                { status: res.status }
            );
        }

        return NextResponse.json(data);
    } catch (error: unknown) {
        if (error instanceof GatewayTimeoutError) {
            return NextResponse.json({ error: error.message }, { status: 504 });
        }
        return NextResponse.json(
            { error: getRequestErrorMessage(error, "Login failed") },
            { status: 500 }
        );
    }
}
