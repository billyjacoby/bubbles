import { NextResponse } from "next/server";
import { ApiError, normalizeServerUrl, ping } from "@bubbles/shared";
import { clearConnection, setConnection } from "@/lib/session";

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const { serverUrl, password } = body ?? {};
  if (typeof serverUrl !== "string" || !serverUrl.trim() ||
      typeof password !== "string" || !password.trim()) {
    return NextResponse.json(
      { error: "Server URL and password are both required." },
      { status: 400 },
    );
  }

  let origin: string;
  try {
    origin = normalizeServerUrl(serverUrl);
  } catch {
    return NextResponse.json({ error: "That server URL is not valid." }, { status: 400 });
  }

  const connection = { serverUrl: origin, password };
  try {
    if (!(await ping(connection, AbortSignal.timeout(15_000)))) {
      return NextResponse.json({ error: "Expected a BlueBubbles ping response." }, { status: 502 });
    }
  } catch (error) {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
      return NextResponse.json({ error: "Incorrect server password." }, { status: 401 });
    }
    return NextResponse.json(
      { error: "Could not verify BlueBubbles. Check the URL and server." },
      { status: 502 },
    );
  }

  const cacheId = await setConnection(connection);
  return NextResponse.json({ serverUrl: origin, cacheId });
}

export async function DELETE() {
  await clearConnection();
  return NextResponse.json({ ok: true });
}
