import { test } from 'node:test';
import assert from 'node:assert/strict';
import { officeKind, officeToText } from '../src/server/docs/office.ts';
import { readZip } from '../src/server/docs/zip.ts';
import { makeZip } from './zip-helper.ts';

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

test('zip : lecture des entrées compressées', () => {
  const entries = readZip(makeZip({ 'a.txt': 'bonjour', 'dossier/é.txt': 'accentué' }));
  assert.deepEqual(entries.map((e) => e.name), ['a.txt', 'dossier/é.txt']);
  assert.equal(entries[1].read().toString(), 'accentué');
});

test('officeKind', () => {
  assert.equal(officeKind('a/b/Offre.DOCX'), 'docx');
  assert.equal(officeKind('t.xlsm'), 'xlsx');
  assert.equal(officeKind('p.ppsx'), 'pptx');
  assert.equal(officeKind('vieux.doc'), null);
});

test('word : puces, tabulations, révisions, zones de texte, tableaux imbriqués, entités, notes', () => {
  const doc = `<?xml version="1.0"?><w:document ${W} xmlns:mc="m"><w:body>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/></w:numPr></w:pPr><w:r><w:t>Pri</w:t></w:r><w:proofErr w:type="spellStart"/><w:r><w:t xml:space="preserve">x :</w:t></w:r><w:r><w:tab/><w:t>48 000 €</w:t></w:r></w:p>
    <w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><w:txbxContent><w:p><w:r><w:t>Encadré</w:t></w:r></w:p></w:txbxContent></w:drawing></mc:Choice><mc:Fallback><w:pict><w:txbxContent><w:p><w:r><w:t>Encadré</w:t></w:r></w:p></w:txbxContent></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>
    <w:p><w:r><w:delText>supprimé</w:delText></w:r><w:ins><w:r><w:t>ajouté</w:t></w:r></w:ins><w:r><w:instrText>PAGE</w:instrText></w:r></w:p>
    <w:tbl><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p><w:p><w:r><w:t>suite</w:t></w:r></w:p></w:tc><w:tc><w:tbl><w:tr><w:tc><w:p><w:r><w:t>x</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>y</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p/></w:tc></w:tr></w:tbl>
    <w:p><w:r><w:t>R&amp;D &lt;10&gt; &#233;t&#xE9;</w:t><w:br/><w:t>ligne 2</w:t></w:r></w:p>
  </w:body></w:document>`;
  const rels = `<Relationships><Relationship Id="rId1" Type="http://x/officeDocument" Target="word/document.xml"/></Relationships>`;
  const docRels = `<Relationships><Relationship Id="rId9" Type="http://x/footnotes" Target="footnotes.xml"/></Relationships>`;
  const notes = `<w:footnotes ${W}><w:footnote w:id="0"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:id="1"><w:p><w:r><w:t>Source : étude 2025</w:t></w:r></w:p></w:footnote></w:footnotes>`;
  const text = officeToText(
    makeZip({ '_rels/.rels': rels, 'word/document.xml': doc, 'word/_rels/document.xml.rels': docRels, 'word/footnotes.xml': notes }),
    'docx',
  );
  assert.equal(
    text,
    ['• Prix : 48 000 €', 'Encadré', '', 'ajouté', 'A suite | x | y', '', 'R&D <10> été', 'ligne 2', '', 'Notes de bas de page :', 'Source : étude 2025'].join('\n'),
  );
});

test('excel : feuilles, chaînes partagées, dates, pourcentages, formules, colonnes décalées', () => {
  const rels = `<Relationships><Relationship Id="rId1" Type="http://x/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  const wb = `<workbook xmlns:r="r"><workbookPr date1904="0"/><sheets>
    <sheet name="Prix &amp; délais" sheetId="1" r:id="rId1"/><sheet name="Interne" sheetId="2" state="hidden" r:id="rId2"/><sheet name="Graph" sheetId="3" r:id="rId5"/>
  </sheets></workbook>`;
  const wbRels = `<Relationships>
    <Relationship Id="rId1" Type="http://x/worksheet" Target="worksheets/sheet1.xml"/>
    <Relationship Id="rId2" Type="http://x/worksheet" Target="/xl/worksheets/sheet2.xml"/>
    <Relationship Id="rId5" Type="http://x/chartsheet" Target="chartsheets/sheet1.xml"/>
    <Relationship Id="rId3" Type="http://x/sharedStrings" Target="sharedStrings.xml"/>
    <Relationship Id="rId4" Type="http://x/styles" Target="styles.xml"/>
  </Relationships>`;
  const sst = `<sst><si><t>Offre</t></si><si><r><t>Éco</t></r><r><rPr/><t xml:space="preserve">nomie</t></r><rPh><t>X</t></rPh></si><si><t>Date</t></si></sst>`;
  const styles = `<styleSheet><numFmts><numFmt numFmtId="164" formatCode="0.0%"/><numFmt numFmtId="165" formatCode="#,##0\\ &quot;€&quot;"/><numFmt numFmtId="166" formatCode="[$-40C]d\\ mmmm\\ yyyy"/></numFmts>
    <cellXfs count="5"><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="165"><alignment/></xf><xf numFmtId="14"/><xf numFmtId="166"/></cellXfs></styleSheet>`;
  const sheet1 = `<worksheet><sheetData>
    <row r="2"><c r="B2" t="s"><v>0</v></c><c r="C2" t="s"><v>1</v></c><c r="D2" t="s"><v>2</v></c><c r="E2" t="inlineStr"><is><t>Prix</t></is></c></row>
    <row r="3"><c r="B3" t="str"><f>A1&amp;"x"</f><v>Solvéo</v></c><c r="C3" s="1"><v>0.215</v></c><c r="D3" s="3"><v>46365</v></c><c r="E3" s="2"><f>SUM(A1:A2)</f><v>160507</v></c></row>
    <row r="4"><c r="B4" t="b"><v>1</v></c><c t="e"><v>#DIV/0!</v></c><c r="D4" s="4"><v>46031</v></c><c r="E4"><v>0.30000000000000004</v></c><c r="F4" s="1"/></row>
    <row r="5"/>
  </sheetData></worksheet>`;
  const sheet2 = `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Ligne rouge 24 mois</t></is></c></row></sheetData></worksheet>`;
  const text = officeToText(
    makeZip({
      '_rels/.rels': rels,
      'xl/workbook.xml': wb,
      'xl/_rels/workbook.xml.rels': wbRels,
      'xl/sharedStrings.xml': sst,
      'xl/styles.xml': styles,
      'xl/worksheets/sheet1.xml': sheet1,
      'xl/worksheets/sheet2.xml': sheet2,
    }),
    'xlsx',
  );
  assert.equal(
    text,
    [
      '## Feuille « Prix & délais »',
      'Offre | Économie | Date | Prix',
      'Solvéo | 21.5 % | 09/12/2026 | 160507',
      'VRAI | #DIV/0! | 09/01/2026 | 0.3',
      '',
      '## Feuille « Interne » (masquée)',
      'Ligne rouge 24 mois',
    ].join('\n'),
  );
});

test('powerpoint : ordre des diapositives, tableaux, notes, numéro de diapositive ignoré', () => {
  const rels = `<Relationships><Relationship Id="rId1" Type="http://x/officeDocument" Target="ppt/presentation.xml"/></Relationships>`;
  const pres = `<p:presentation xmlns:p="p" xmlns:r="r"><p:sldIdLst><p:sldId id="257" r:id="rId3"/><p:sldId id="256" r:id="rId2"/></p:sldIdLst></p:presentation>`;
  const presRels = `<Relationships><Relationship Id="rId2" Type="http://x/slide" Target="slides/slide1.xml"/><Relationship Id="rId3" Type="http://x/slide" Target="slides/slide2.xml"/></Relationships>`;
  const slide1 = `<p:sld xmlns:p="p" xmlns:a="a" show="0"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Annexe</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
  const slide2 = `<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>
    <p:sp><p:txBody><a:p><a:r><a:t>ROI en </a:t></a:r><a:r><a:t>4 mois</a:t></a:r></a:p><a:p><a:fld type="slidenum"><a:t>2</a:t></a:fld></a:p></p:txBody></p:sp>
    <p:graphicFrame><a:graphic><a:graphicData><a:tbl><a:tr><a:tc><a:txBody><a:p><a:r><a:t>Kelvio</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>509 000 €</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>
  </p:spTree></p:cSld></p:sld>`;
  const slide2Rels = `<Relationships><Relationship Id="rId1" Type="http://x/notesSlide" Target="../notesSlides/notesSlide7.xml"/></Relationships>`;
  const notes = `<p:notes xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Citer le pilote Carnot</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:txBody><a:p><a:fld type="slidenum"><a:t>2</a:t></a:fld></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`;
  const text = officeToText(
    makeZip({
      '_rels/.rels': rels,
      'ppt/presentation.xml': pres,
      'ppt/_rels/presentation.xml.rels': presRels,
      'ppt/slides/slide1.xml': slide1,
      'ppt/slides/slide2.xml': slide2,
      'ppt/slides/_rels/slide2.xml.rels': slide2Rels,
      'ppt/notesSlides/notesSlide7.xml': notes,
    }),
    'pptx',
  );
  assert.equal(
    text,
    ['## Diapositive 1', 'ROI en 4 mois', 'Kelvio | 509 000 €', "Notes de l'orateur :", 'Citer le pilote Carnot', '', '## Diapositive 2 (masquée)', 'Annexe'].join('\n'),
  );
});

test('fichier protégé par mot de passe : message clair', () => {
  const ole = Buffer.from('d0cf11e0a1b11ae1000000000000', 'hex');
  assert.throws(() => officeToText(ole, 'docx'), /password/);
  assert.throws(() => officeToText(Buffer.from('pas un zip'), 'xlsx'), /not a valid Office file/);
});
