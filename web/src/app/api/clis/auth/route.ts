import { NextResponse } from "next/server";
import { cliAuthStatuses } from "@/lib/terminal/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Installed AI CLIs and, where the CLI can say, whether it is logged in. Lets
// the CLI tab show "not logged in" before a run fails on it.
export async function GET() {
  return NextResponse.json({ clis: await cliAuthStatuses() });
}
