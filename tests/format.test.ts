import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyStart, parseSuggestion } from '../src/shared/suggestion-format.ts';

test('analyse du format imposé, y compris en cours de streaming', () => {
  const raw = `DIT: Le prix dépasse leur budget.
REPONSE: Je comprends. L'abonnement est remboursé en quatre mois.
FAITS:
- Économies attendues : 576 000 € par an [source: 02-etude-roi-pilote.md]
- Sortie à 12 mois si < 8 % [source: 01-offre-solveo.md]
QUESTION: Quel écart de budget faut-il combler ?`;
  const p = parseSuggestion(raw);
  assert.equal(p.dit, 'Le prix dépasse leur budget.');
  assert.match(p.reponse, /quatre mois/);
  assert.equal(p.faits.length, 2);
  assert.equal(p.faits[0].source, '02-etude-roi-pilote.md');
  assert.equal(p.faits[0].texte, 'Économies attendues : 576 000 € par an');
  assert.match(p.question, /écart/);

  const multi = parseSuggestion('FAITS:\n- Budget 130 000 € contre 147 840 € [source: 05-notes.txt] [source: 01-offre.md]');
  assert.equal(multi.faits[0].texte, 'Budget 130 000 € contre 147 840 €');
  assert.equal(multi.faits[0].source, '05-notes.txt, 01-offre.md');

  const partial = parseSuggestion('DIT: Le prix\nREPONSE: Je compr');
  assert.equal(partial.reponse, 'Je compr');
  assert.equal(partial.faits.length, 0);
});

test('détection précoce de « RIEN »', () => {
  assert.equal(classifyStart(''), 'unknown');
  assert.equal(classifyStart('R'), 'unknown');
  assert.equal(classifyStart('RIE'), 'unknown');
  assert.equal(classifyStart('RIEN'), 'empty');
  assert.equal(classifyStart('D'), 'content');
  assert.equal(classifyStart('DIT: x'), 'content');
  assert.equal(classifyStart('RE'), 'content');
});
