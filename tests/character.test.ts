import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSheetText, mergeSnapshot } from '../src/capture/character.ts';

const url = 'https://www.dndbeyond.com/characters/900000007';
const observed = 'Tobin Hale MANAGE Male Elf Rogue 9 Level 9 Ability Scores STRENGTH - 1 8 HIT POINTS HEAL DAMAGE CURRENT 25 / Max hit points 57 TEMP 11 INITIATIVE INITIATIVE + 3 ARMOR CLASS ARMOR 14 CLASS';

test('extracts values from the previously observed Tobin sheet format', () => {
  const snapshot = parseSheetText(observed, url, 100)!;
  assert.equal(snapshot.sourceId, '900000007');
  assert.deepEqual(Object.fromEntries(Object.entries(snapshot.fields).filter(([key])=>!key.includes('.'))), { name: 'Tobin Hale', level: 9, hpCurrent: 25, hpMaximum: 57, hpTemporary: 11, armorClass: 14, initiative: 3 });
});

test('partial and out-of-order snapshots preserve newer field evidence', () => {
  const snapshot = parseSheetText(observed, url, 100)!;
  const initial = mergeSnapshot({}, snapshot);
  const changed = mergeSnapshot(initial, { ...snapshot, observedAt: 200, fields: { hpCurrent: 0 } });
  assert.equal(changed.hpCurrent.value, 0);
  assert.equal(changed.hpMaximum.value, 57);
  assert.equal(mergeSnapshot(changed, snapshot).hpCurrent.value, 0);
  assert.throws(() => mergeSnapshot(changed, { ...snapshot, sourceId: '2', observedAt: 300 }));
});

test('rejects unrelated pages and loading screens', () => {
  assert.equal(parseSheetText(observed, 'https://example.com/characters/900000007'), null);
  assert.equal(parseSheetText('Loading character', url), null);
});

test('live seven-character core formats preserve identity and HP labels', () => {
  const cases = [
    ['900000001',"Thessa",50,65,11,15,1],
    ['900000002','Bram',33,48,11,16,6],
    ['900000003','Mira Ashgrove',47,48,'--',17,1],
    ['900000004',"Ossa the Unbound",61,112,'--',18,0],
    ['900000005','Selka',22,30,'--',11,1],
    ['900000006','Elric Vane',42,82,11,17,8],
    ['900000007','Tobin Hale',25,57,11,14,3]
  ];
  for (const [id,name,current,maximum,temp,ac,initiative] of cases) {
    const text = `${name}\nMANAGE\nLevel 9\nAbility Scores\nCURRENT\n${current}\n/\nMAX\nMax hit points\n${maximum}\nTEMP\n${temp}\nARMOR CLASS\nARMOR\n${ac}\nCLASS\nINITIATIVE\nINITIATIVE\n+\n${initiative}`;
    const result = parseSheetText(text, `https://www.dndbeyond.com/characters/${id}`)!;
    assert.equal(result.fields.hpCurrent,current);
    assert.equal(result.fields.hpMaximum,maximum);
    assert.equal(result.fields.hpTemporary,temp === '--' ? 0 : temp);
    assert.equal(result.fields.armorClass,ac);
    assert.equal(result.fields.initiative,initiative);
  }
  assert.equal(parseSheetText(observed,'invalid-url'),null);
});
