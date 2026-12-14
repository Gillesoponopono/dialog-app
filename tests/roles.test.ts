import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRole, roleLabel, roleProblem, rolePrompt, ROLE_IDS } from '../src/shared/roles.ts';
import { buildSystemPrompt } from '../src/server/ai/prompt.ts';

test('rôle non précisé : rien ajouté au prompt (prompt inchangé, cache gardé)', () => {
  assert.equal(rolePrompt({ id: 'libre', precision: '' }), '');
  const base = buildSystemPrompt({ context: '', docs: [], bankYaml: '' });
  assert.equal(buildSystemPrompt({ context: '', docs: [], bankYaml: '', role: '' }), base);
});

test('rôle choisi : qui je suis, qui est en face, réponses et questions adaptées', () => {
  const p = rolePrompt({ id: 'recruteur', precision: 'Poste : développeur senior, équipe paiement.' });
  assert.match(p, /^<role_utilisateur>/);
  assert.match(p, /Moi \(l'utilisateur\) : le recruteur/);
  assert.match(p, /Eux \(l'interlocuteur\) : le candidat/);
  assert.match(p, /QUESTION : toujours une question/);
  assert.match(p, /Précisions de l'utilisateur : Poste : développeur senior/);
  const vc = rolePrompt({ id: 'investisseur', precision: '' });
  assert.match(vc, /due diligence/);
  assert.doesNotMatch(vc, /Précisions/);
  // Placé juste après les consignes, avant le contexte et le dossier.
  const sys = buildSystemPrompt({ context: 'Notes', docs: [], bankYaml: '', role: p });
  assert.ok(sys.indexOf('<role_utilisateur>') < sys.indexOf('<contexte_appel>'));
  assert.ok(sys.indexOf('Format exact') < sys.indexOf('<role_utilisateur>'));
});

test('rôle « Autre » : décrit par l’utilisateur, obligatoire', () => {
  assert.match(rolePrompt({ id: 'autre', precision: 'Médiateur entre deux associés' }), /décrit par lui-même : Médiateur/);
  assert.equal(roleLabel({ id: 'autre', precision: 'Médiateur entre deux associés\nsuite' }), 'Médiateur entre deux associés');
  assert.equal(roleProblem({ id: 'autre', precision: '  ' }), 'Describe your role in the details.');
});

test('validation et lecture tolérante', () => {
  assert.equal(roleProblem({ id: 'pirate' }), 'Unknown role.');
  assert.equal(roleProblem(null), 'Unknown role.');
  assert.match(roleProblem({ id: 'candidat', precision: 'x'.repeat(1001) })!, /too long/);
  assert.equal(roleProblem({ id: 'fondateur' }), null);
  assert.deepEqual(normalizeRole({ id: 'pirate', precision: 3 }), { id: 'libre', precision: '' });
  assert.deepEqual(normalizeRole({ id: 'candidat', precision: '  Data engineer \r\n' }), { id: 'candidat', precision: 'Data engineer' });
  for (const id of ROLE_IDS) assert.ok(roleLabel({ id, precision: id === 'autre' ? 'x' : '' }));
});

test('langue : la réponse et la question à poser suivent la langue de l’interlocuteur', () => {
  const sys = buildSystemPrompt({ context: '', docs: [], bankYaml: '' });
  assert.match(sys, /REPONSE et QUESTION sont dites telles quelles à l'interlocuteur : écris-les dans la langue qu'il parle/);
});
