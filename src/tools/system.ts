// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Dave Kopecek

import { z } from "zod";
import type { AntmanClient } from "../client.js";
import { defineTool, type ToolContext } from "./define.js";

type BackupRecord = Record<string, unknown>;

function backupIdOf(b: BackupRecord): string | undefined {
  const v = b["backup-id"] ?? b["id"] ?? b["backupId"];
  if (typeof v === "string") return v;
  if (typeof v === "number") return String(v);
  return undefined;
}

function backupAntletOf(b: BackupRecord): string | undefined {
  const v = b["antlet-name"] ?? b["antletName"] ?? b["dname"] ?? b["antlet"];
  return typeof v === "string" ? v : undefined;
}

function backupTimeOf(b: BackupRecord): number {
  for (const k of ["date", "created", "timestamp", "created-at", "time", "createdAt", "created_at"]) {
    const v = b[k];
    if (v != null) {
      const t = typeof v === "number" ? v : new Date(String(v)).getTime();
      if (!isNaN(t)) return t;
    }
  }
  return NaN;
}

/**
 * Returns an error message if the backup must not be deleted (it is the most
 * recent or only backup for its antlet), or null when deletion is allowed.
 * Fails safe: returns an error when it cannot determine the answer.
 */
function parseBackupId(id: string): string | number {
  const n = Number(id);
  return Number.isInteger(n) && n > 0 ? n : id;
}

async function guardLastBackup(client: AntmanClient, id: string): Promise<string | null> {
  let backups: unknown;
  try {
    backups = await client.get("/api/backups?account=true");
  } catch {
    return "Cannot verify backup safety: failed to retrieve the backup list";
  }
  if (!Array.isArray(backups)) {
    return "Cannot verify backup safety: unexpected response from backup list";
  }

  const target = (backups as BackupRecord[]).find((b) => backupIdOf(b) === id);
  if (!target) return null;

  const antlet = backupAntletOf(target);
  if (!antlet) {
    return "Refusing to delete: cannot determine which antlet this backup belongs to";
  }

  const forAntlet = (backups as BackupRecord[]).filter((b) => backupAntletOf(b) === antlet);
  if (forAntlet.length <= 1) {
    return `Refusing to delete the only backup for antlet "${antlet}"`;
  }

  const targetTime = backupTimeOf(target);
  if (isNaN(targetTime)) {
    return `Refusing to delete: cannot determine whether this is the most recent backup for antlet "${antlet}"`;
  }

  const hasNewer = forAntlet.some((b) => backupIdOf(b) !== id && backupTimeOf(b) > targetTime);
  if (!hasNewer) {
    return `Refusing to delete the most recent backup for antlet "${antlet}"`;
  }

  return null;
}

export function registerSystemTools(ctx: ToolContext): void {
  const { client } = ctx;

  defineTool(
    ctx,
    "antsle_get_system_info",
    {
      title: "Get system info",
      description: "Get antMan and OS versions, hardware specs, memory usage and ZFS pools in one call.",
      readOnly: true,
    },
    async () => {
      const parts = {
        antmanVersion: "/api/antman-version",
        osVersion: "/api/antsleos-version",
        hardware: "/api/system/hardware",
        memory: "/api/mem",
        zpools: "/api/list-zpools",
      };
      const entries = await Promise.all(
        Object.entries(parts).map(async ([key, path]) => {
          try {
            return [key, await client.get(path)] as const;
          } catch (err) {
            return [key, { error: err instanceof Error ? err.message : String(err) }] as const;
          }
        }),
      );
      return Object.fromEntries(entries);
    },
  );

  defineTool(
    ctx,
    "antsle_list_services",
    {
      title: "List services",
      description: "List system services on the antsle host and their status.",
      readOnly: true,
    },
    () => client.get("/api/system/list-services"),
  );

  defineTool(
    ctx,
    "antsle_list_backups",
    {
      title: "List backups",
      description: "List antlet backups, including cloud backups. Optionally filter by antlet name.",
      input: { antletName: z.string().optional().describe("Filter to one antlet's backups") },
      readOnly: true,
    },
    ({ antletName }) => {
      let path = "/api/backups?account=true";
      if (antletName) path += `&antlet-name=${encodeURIComponent(antletName)}`;
      return client.get(path);
    },
  );

  defineTool(
    ctx,
    "antsle_list_scheduled_backups",
    {
      title: "List scheduled backups",
      description: "List antlets that have daily backups scheduled.",
      readOnly: true,
    },
    () => client.get("/api/backups/get-all-scheduled-backups"),
  );

  defineTool(
    ctx,
    "antsle_delete_backup",
    {
      title: "Delete backup",
      description:
        "Permanently delete an antlet backup. The most recent backup for each antlet cannot be " +
        "deleted. Use antsle_list_backups to find backup IDs.",
      input: { backupId: z.string().min(1).describe("Backup ID from antsle_list_backups") },
      destructive: true,
    },
    async ({ backupId: id }) => {
      const refusal = await guardLastBackup(client, id);
      if (refusal) throw new Error(refusal);
      return client.delete("/api/backups/delete-backup", { "backup-id": parseBackupId(id) });
    },
  );

  defineTool(
    ctx,
    "antsle_delete_local_backup",
    {
      title: "Delete local backup copy",
      description:
        "Delete the local copy of an antlet backup, keeping the remote copy. The most recent " +
        "backup for each antlet cannot be deleted. Use antsle_list_backups to find backup IDs.",
      input: { backupId: z.string().min(1).describe("Backup ID from antsle_list_backups") },
      destructive: true,
    },
    async ({ backupId: id }) => {
      const refusal = await guardLastBackup(client, id);
      if (refusal) throw new Error(refusal);
      return client.delete("/api/backups/delete-local-copy", { "backup-id": parseBackupId(id) });
    },
  );
}
