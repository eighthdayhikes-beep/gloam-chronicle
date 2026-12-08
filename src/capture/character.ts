export interface CharacterSnapshot {
  source: 'dndbeyond';
  sourceId: string;
  url: string;
  observedAt: number;
  fields: Record<string, string | number>;
  evidence: string;
}

// Parse the rendered sheet's text. Missing fields stay absent so a partially
// loaded sheet cannot erase a previously observed value.
export function parseSheetText(text: string, url: string, observedAt = Date.now()): CharacterSnapshot | null {
  let location: URL;
  try { location = new URL(url); } catch { return null; }
  const sourceId = location.pathname.match(/^\/characters\/(\d+)\/?$/)?.[1];
  if (location.origin !== 'https://www.dndbeyond.com' || !sourceId) return null;
  const evidence=text.replace(/\uFFFC/g,'').replace(/\r\n?/g,'\n').replace(/[^\S\n]+/g,' ')
    .split('\n').map(line=>line.trim()).join('\n').replace(/\n{3,}/g,'\n\n').trim();
  const normalized = evidence.replace(/\s+/g, ' ');
  const name = normalized.match(/^(.{1,100}?) MANAGE /)?.[1]?.trim();
  // Start at the character heading when the caller supplies the sheet region.
  if (!name || name.length > 100 || !/\bAbility Scores\b/.test(normalized)) return null;
  const fields: CharacterSnapshot['fields'] = { name };
  const patterns = {
    level: /\bLevel (\d{1,2})\b/,
    hpCurrent: /\bCURRENT (\d+) \/ (?:MAX )?Max hit points/,
    hpMaximum: /\bMax hit points (\d+)\b/,
    hpTemporary: /\bTEMP (\d+)\b/,
    armorClass: /\bARMOR CLASS ARMOR (\d+) CLASS\b/,
    initiative: /\bINITIATIVE(?: INITIATIVE)? ([+-])\s*(\d+)\b/
  };
  for (const [key, pattern] of Object.entries(patterns)) {
    const match = normalized.match(pattern);
    if (!match) continue;
    fields[key as keyof typeof fields] = key === 'initiative' ? Number(match[1] + match[2]) : Number(match[1]);
  }
  if (/\bTEMP --\b/.test(normalized) || /\bTEMP --(?: |$)/.test(normalized)) fields.hpTemporary = 0;
  for (const ability of ['Strength','Dexterity','Constitution','Intelligence','Wisdom','Charisma']) {
    const score = normalized.match(new RegExp('\\b'+ability.toUpperCase()+' ([+-])\\s*(\\d+) (\\d+)\\b'));
    if (score) { fields['ability.'+ability]=Number(score[3]); fields['modifier.'+ability]=Number(score[1]+score[2]); }
    const save=normalized.match(new RegExp('\\b'+ability+' Saving Throw (?:[A-Z]{3} )?([+-])\\s*(\\d+)'));
    if (save) fields['save.'+ability]=Number(save[1]+save[2]);
  }
  return { source: 'dndbeyond', sourceId, url: location.origin + location.pathname, observedAt, fields, evidence };
}

export interface CapturedField {
  value: string | number;
  observedAt: number;
  sourceId: string;
}

export function mergeSnapshot(previous: Record<string, CapturedField>, snapshot: CharacterSnapshot): Record<string, CapturedField> {
  if (Object.values(previous).some(field => field.sourceId !== snapshot.sourceId)) throw new Error('Cannot merge different characters');
  const result = { ...previous };
  for (const [key, value] of Object.entries(snapshot.fields)) {
    const existing = result[key];
    if (existing && existing.sourceId !== snapshot.sourceId) throw new Error('Cannot merge different characters');
    if (existing && existing.observedAt >= snapshot.observedAt) continue;
    result[key] = { value, observedAt: snapshot.observedAt, sourceId: snapshot.sourceId };
  }
  return result;
}
