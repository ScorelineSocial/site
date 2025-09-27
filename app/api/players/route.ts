// next api route, return players.json
import { NextResponse } from "next/server";
import players from "@/data/players.json";

export async function GET() {
  return NextResponse.json(players);
}
