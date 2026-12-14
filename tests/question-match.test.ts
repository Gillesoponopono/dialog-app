import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keyWords, questionAsked } from '../src/shared/question-match.ts';

test('question posée : reformulée avec la plupart de ses mots', () => {
  const q = 'Quels critères regardez-vous en priorité pour un ticket seed dans la climate tech ?';
  assert.ok(questionAsked(q, 'Et vous, qu’est-ce que vous regardez en priorité comme critères pour un ticket seed en climate tech ?'));
  assert.ok(questionAsked('Quelle taille de ticket visez-vous sur ce tour ?', 'Et vous visez quel ticket sur ce tour ?'));
  assert.ok(questionAsked('What is your current annual energy budget?', 'So what would you say your annual energy budget is today?'));
});

test('question pas encore posée : autre sujet, ou trop peu de mots repris', () => {
  const q = 'Quelle taille de ticket visez-vous sur ce tour ?';
  assert.equal(questionAsked(q, 'Nous avons 34 clients payants et aucun départ cette année.'), false);
  assert.equal(questionAsked(q, 'Le tour est ouvert jusqu’en mars.'), false); // un seul mot repris
  assert.equal(questionAsked('Pourquoi ?', 'Pourquoi pas.'), false); // aucun mot significatif
  assert.equal(questionAsked(q, ''), false);
});

test('mots significatifs : sans mots vides ni mots interrogatifs', () => {
  assert.deepEqual(keyWords('Quels sont vos critères ?'), ['criter']);
  assert.deepEqual(keyWords('How much do you plan to raise?'), ['plan', 'raise']);
});
