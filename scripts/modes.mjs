// Modi des Dauer-Test-Bots: safe (Standard) / moderat / risiko. Parameter in config/settings.json -> "modes".
// Aktiver Modus in config/mode.json (gesetzt von der App über den Workflow mode.yml).
import fs from 'node:fs';
import { execSync } from 'node:child_process';

export function settingsFor(S0, mode) {
  const name = S0.modes?.[mode] ? mode : 'safe';
  const { label, info, ...m } = S0.modes?.[name] || {};
  return { ...S0, ...m, mode_name: name, mode_label: label || name, max_hold_min: S0.session_max_hold_min ?? 120 };
}
/** Aktuellen Modus lesen – mit git aus dem neuesten Stand auf GitHub (Änderung greift sofort), sonst lokale Datei. */
export function readMode(useGit = true) {
  if (useGit) {
    try {
      execSync('git fetch -q origin main', { stdio: 'ignore', timeout: 30000 });
      return JSON.parse(execSync('git show origin/main:config/mode.json', { timeout: 10000 }).toString()).mode || 'safe';
    } catch {}
  }
  try { return JSON.parse(fs.readFileSync('config/mode.json', 'utf8')).mode || 'safe'; } catch { return 'safe'; }
}
