// Durable JSON state store — zero dependencies.
//
// The whole app state (agents + policies, spent-today counters, approval
// queue, audit log, used payment hashes, open 402 challenges) is small, so a
// single JSON file with atomic replace (write temp file, then rename) is
// enough durability for a single-process server: a crash mid-write can never
// leave a half-written state file behind.
//
// The data file contains no secrets — only policies, counters and public
// transaction hashes — but it is still gitignored (data/) because it is
// runtime state, not source.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const STATE_VERSION = 2;

export class JsonStore {
  /** @param {string|null} filePath null = in-memory only (tests, demos). */
  constructor(filePath) {
    this.filePath = filePath ?? null;
  }

  /** Load persisted state, or null when there is none / persistence is off. */
  load() {
    if (!this.filePath || !existsSync(this.filePath)) return null;
    let raw;
    try {
      raw = readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.agents)) {
        throw new Error('unexpected state shape');
      }
      return parsed;
    } catch (err) {
      // Never silently discard a corrupt state file: quarantine it so the
      // operator can inspect/recover, then start fresh.
      const quarantine = `${this.filePath}.corrupt-${Date.now()}`;
      try {
        renameSync(this.filePath, quarantine);
      } catch {
        /* if even quarantine fails, still start fresh rather than crash-loop */
      }
      console.error(
        `Allowance402: state file ${this.filePath} was unreadable (${err.message}); ` +
          `moved to ${quarantine} and starting with fresh state.`,
      );
      return null;
    }
  }

  /** Persist state atomically. No-op when persistence is off. */
  save(state) {
    if (!this.filePath) return;
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify({ version: STATE_VERSION, ...state }, null, 2));
    renameSync(tmp, this.filePath);
  }
}
