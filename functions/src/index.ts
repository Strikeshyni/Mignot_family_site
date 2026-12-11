import { initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getDatabase } from "firebase-admin/database";
import { getStorage } from "firebase-admin/storage";
import { randomUUID } from "node:crypto";
import { defineSecret } from "firebase-functions/params";
import { HttpsError, onCall } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";

initializeApp();
const db = getDatabase();
const familyAccessCode = defineSecret("FAMILY_ACCESS_CODE");

function requireFamilyReader(request: { auth?: { uid: string; token: Record<string, unknown> } | null }) {
  if (!request.auth || request.auth.token.familyReader !== true) {
    throw new HttpsError("permission-denied", "Accès familial requis.");
  }
  return request.auth;
}

/** Le code est vérifié côté serveur. Le code et son empreinte ne sont jamais livrés au navigateur. */
export const unlockFamilyAccess = onCall(
  { secrets: [familyAccessCode], enforceAppCheck: true },
  async (request) => {
    const code = typeof request.data?.code === "string" ? request.data.code.trim() : "";
    const expected = familyAccessCode.value();
    if (!/^\d{4}$/.test(code) || !expected || code !== expected) {
      throw new HttpsError("permission-denied", "Code familial incorrect.");
    }
    const uid = `family-reader-${randomUUID()}`;
    const customToken = await getAuth().createCustomToken(uid, { familyReader: true });
    return { customToken };
  }
);

/** Les propositions sont enregistrées côté serveur et tracées, sans modifier directement l'arbre. */
export const submitGenealogySuggestion = onCall(
  { enforceAppCheck: true },
  async (request) => {
    const actor = requireFamilyReader(request);
    const payload = request.data?.suggestion;
    if (!payload || typeof payload !== "object" || !payload.personne || !["ajout", "modification"].includes(payload.type)) {
      throw new HttpsError("invalid-argument", "Proposition invalide.");
    }
    const id = randomUUID();
    const now = Date.now();
    const suggestion = {
      ...payload,
      status: "pending",
      createdAt: now,
      submittedBy: actor.uid
    };
    const updates: Record<string, unknown> = {};
    updates[`suggestions/${id}`] = suggestion;
    updates[`audit/${id}`] = {
      action: "suggestion_submitted",
      recordId: payload.personne.id ?? null,
      actorUid: actor.uid,
      timestamp: now,
      after: payload,
      before: payload.avant ?? null
    };
    await db.ref().update(updates);
    return { id, status: "pending" };
  }
);

/** Sauvegarde quotidienne de la base entière dans un bucket privé Cloud Storage. */
export const backupRealtimeDatabase = onSchedule(
  { schedule: "every day 03:15", timeZone: "Europe/Paris", region: "europe-west1" },
  async () => {
    const snapshot = await db.ref().get();
    const payload = JSON.stringify(snapshot.val() ?? {});
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const bucket = getStorage().bucket();
    const file = bucket.file(`database-backups/${stamp}.json`);
    await file.save(payload, {
      contentType: "application/json",
      resumable: false,
      metadata: { cacheControl: "private, no-store" }
    });
    await db.ref(`backups/${stamp.replace(/[^a-zA-Z0-9_-]/g, "_")}`).set({
      storagePath: file.name,
      createdAt: Date.now(),
      bytes: Buffer.byteLength(payload)
    });
  }
);
