import Database from "better-sqlite3";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AppDatabase } from "../../src/server/data/db.js";

describe("AppDatabase", () => {
  it("indexes drafts and forks without duplicating SDK sessions", async () => {
    const dir = await mkdtemp(join(tmpdir(), "remoter-db-"));
    const db = new AppDatabase(join(dir, "test.sqlite3"));
    const projectPath = "/tmp/project";
    const draft = db.createDraftSession(projectPath, "model", "default");
    expect(db.getSession(draft.id)?.state).toBe("draft");
    expect(db.getSession(draft.id)?.effort_level).toBe("default");
    db.updateSession(draft.id, { effortLevel: "medium" });
    expect(db.getSession(draft.id)?.effort_level).toBe("medium");
    const imported = db.importSession({ sdkSessionId: "sdk-1", projectId: projectPath, model: "model", summary: "one" });
    const importedAgain = db.importSession({ sdkSessionId: "sdk-1", projectId: projectPath, model: "model", summary: "updated" });
    expect(importedAgain.id).toBe(imported.id);
    expect(db.listSessions(projectPath, 10, 0)).toHaveLength(2);
    const fork = db.insertFork({
      sdkSessionId: "sdk-fork", projectId: projectPath, model: "model", permissionMode: "default",
      effortLevel: "medium", parentSessionId: imported.id, parentMessageId: "message-1", title: "Fork",
    });
    expect(db.getSession(fork.id)?.effort_level).toBe("medium");
    db.close();
  });

  it("archives sessions out of the main list and deletes them with their uploads", async () => {
    const dir = await mkdtemp(join(tmpdir(), "remoter-db-archive-"));
    const db = new AppDatabase(join(dir, "test.sqlite3"));
    const projectPath = "/tmp/project";
    const keep = db.createDraftSession(projectPath, "model", "default");
    const other = db.createDraftSession(projectPath, "model", "default");
    expect(db.getSession(keep.id)?.archived_at).toBeNull();

    const archived = db.setArchived(other.id, true);
    expect(archived.archived_at).toEqual(expect.any(Number));
    expect(db.listSessions(projectPath, 10, 0).map((session) => session.id)).toEqual([keep.id]);
    expect(db.listSessions(projectPath, 10, 0, true).map((session) => session.id)).toEqual([other.id]);
    expect(db.sessionStatsByProject().get(projectPath)?.count).toBe(1);
    // Re-importing from Claude history must not bring an archived session back.
    db.updateSession(other.id, { sdkSessionId: "sdk-archived" });
    db.importSession({ sdkSessionId: "sdk-archived", projectId: projectPath, model: "model", summary: "again" });
    expect(db.getSession(other.id)?.archived_at).toEqual(expect.any(Number));

    expect(db.setArchived(other.id, false).archived_at).toBeNull();
    expect(db.listSessions(projectPath, 10, 0)).toHaveLength(2);

    db.addUpload({ session_id: other.id, display_name: "a.txt", storage_path: join(dir, "a.txt"), mime: "text/plain", size: 1, sha256: "x" });
    db.deleteSession(other.id);
    expect(db.getSession(other.id)).toBeUndefined();
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM uploads").get()).toEqual({ n: 0 });
    db.close();
  });

  it("rewrites legacy project-id references as paths and drops the projects table", async () => {
    const dir = await mkdtemp(join(tmpdir(), "remoter-db-projects-"));
    const path = join(dir, "test.sqlite3");
    const legacy = new Database(path);
    legacy.exec(`
      CREATE TABLE projects (
        id TEXT PRIMARY KEY,
        path TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        exists_flag INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        sdk_session_id TEXT,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL DEFAULT '',
        summary TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL,
        permission_mode TEXT NOT NULL,
        effort_level TEXT NOT NULL DEFAULT 'default',
        state TEXT NOT NULL,
        git_branch TEXT,
        parent_session_id TEXT,
        parent_message_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      INSERT INTO projects VALUES ('p1', '/tmp/legacy', 'legacy', 1, 1, 1);
      INSERT INTO sessions VALUES ('legacy', 'sdk-1', 'p1', 'Legacy', '', 'model', 'default', 'default', 'idle', NULL, NULL, NULL, 1, 1);
    `);
    legacy.close();

    const db = new AppDatabase(path);
    expect(db.getSession("legacy")?.project_id).toBe("/tmp/legacy");
    expect([...db.sessionStatsByProject().keys()]).toEqual(["/tmp/legacy"]);
    expect(db.createDraftSession("/tmp/legacy", "model", "default").project_id).toBe("/tmp/legacy");
    db.close();
  });

  it("adds a default effort level when upgrading an existing database", async () => {
    const dir = await mkdtemp(join(tmpdir(), "remoter-db-migration-"));
    const path = join(dir, "test.sqlite3");
    const legacy = new Database(path);
    legacy.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        sdk_session_id TEXT,
        project_id TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        summary TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL,
        permission_mode TEXT NOT NULL,
        state TEXT NOT NULL,
        git_branch TEXT,
        parent_session_id TEXT,
        parent_message_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      INSERT INTO sessions VALUES ('legacy', NULL, 'project', 'Legacy', '', 'model', 'default', 'idle', NULL, NULL, NULL, 1, 1);
    `);
    legacy.close();

    const db = new AppDatabase(path);
    expect(db.getSession("legacy")?.effort_level).toBe("default");
    db.close();
  });
  it("folds sessions stored under another spelling of a project path into one row each", async () => {
    const dir = await mkdtemp(join(tmpdir(), "remoter-db-alias-"));
    const db = new AppDatabase(join(dir, "test.sqlite3"));
    const canonical = "/Users/me/Playground/app";
    const alias = "/Users/me/playground/app";
    // Imported under both spellings; the alias copy is the one the reader actually ran.
    const usedAlias = db.importSession({ sdkSessionId: "sdk-used", projectId: alias, model: "model", updatedAt: 100 });
    const idleCanonical = db.importSession({ sdkSessionId: "sdk-used", projectId: canonical, model: "model", updatedAt: 100 });
    db.updateSession(usedAlias.id, { state: "interrupted", permissionMode: "acceptEdits" });
    db.addUpload({ session_id: idleCanonical.id, display_name: "a.txt", storage_path: join(dir, "a.txt"), mime: "text/plain", size: 1, sha256: "x" });
    // Plain duplicates: the canonical row stays.
    const idleAlias = db.importSession({ sdkSessionId: "sdk-idle", projectId: alias, model: "model", updatedAt: 50 });
    const keptCanonical = db.importSession({ sdkSessionId: "sdk-idle", projectId: canonical, model: "model", updatedAt: 50 });
    // Only under the alias, plus a draft and a fork pointing at a row that goes away.
    const onlyAlias = db.importSession({ sdkSessionId: "sdk-alone", projectId: alias, model: "model", updatedAt: 10 });
    const draft = db.createDraftSession(alias, "model", "default");
    const fork = db.insertFork({
      sdkSessionId: "sdk-fork", projectId: canonical, model: "model", permissionMode: "default",
      effortLevel: "default", parentSessionId: idleCanonical.id, parentMessageId: "m", title: "Fork",
    });

    expect(db.mergeProjectAliases(new Map([[alias, canonical], [canonical, canonical]]))).toBe(2);

    expect(db.projectIds()).toEqual([canonical]);
    expect(db.getSession(idleCanonical.id)).toBeUndefined();
    expect(db.getSession(idleAlias.id)).toBeUndefined();
    expect(db.getSession(usedAlias.id)).toMatchObject({ project_id: canonical, permission_mode: "acceptEdits" });
    expect(db.getSession(keptCanonical.id)?.project_id).toBe(canonical);
    expect(db.getSession(onlyAlias.id)?.project_id).toBe(canonical);
    expect(db.getSession(draft.id)?.project_id).toBe(canonical);
    expect(db.getSession(fork.id)?.parent_session_id).toBe(usedAlias.id);
    expect(db.raw.prepare("SELECT session_id FROM uploads").get()).toEqual({ session_id: usedAlias.id });
    expect(db.listSessions(canonical, 10, 0)).toHaveLength(5);
    db.close();
  });
});
