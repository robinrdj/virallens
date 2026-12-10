import { PDFDocument, StandardFonts } from "pdf-lib";
import request from "supertest";
import type { createApp } from "../src/app.js";

/** Build a PDF where each inner array is one page of lines. Rows given as arrays become table rows. */
export async function makePdf(pages: (string | string[])[][]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const lines of pages) {
    const page = doc.addPage([612, 792]);
    let y = 740;
    for (const line of lines) {
      if (Array.isArray(line)) {
        line.forEach((cell, i) => page.drawText(cell, { x: 50 + i * 160, y, size: 11, font }));
      } else {
        page.drawText(line, { x: 50, y, size: 11, font });
      }
      y -= 18;
    }
  }
  return Buffer.from(await doc.save());
}

/** A PDF with pages but no text at all, like a scan. */
export async function makeBlankPdf(pageCount = 2): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) doc.addPage([612, 792]);
  return Buffer.from(await doc.save());
}

let counter = 0;
/** Sign up a fresh user and return a cookie-carrying agent. */
export async function signedInAgent(app: ReturnType<typeof createApp>) {
  const agent = request.agent(app);
  const email = `user${++counter}-${Date.now()}@example.com`;
  const res = await agent.post("/api/auth/signup").send({ email, password: "test password" });
  if (res.status !== 201) throw new Error(`signup failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { agent, user: res.body.user as { id: string; email: string } };
}
