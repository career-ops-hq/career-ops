// tests/reply-matcher-german-replies.test.mjs — classifyReply() reads a rejection
// or a receipt written in German.
//
// Both came out Unknown / Needs Review, so reply-watch proposed no tracker update
// for a rejection and asked the user to read every receipt.
// Run: node --test tests/reply-matcher-german-replies.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyReply } from '../reply-matcher.mjs';

const classify = (body, subject = 'Ihre Bewerbung als Entwickler') => classifyReply({ from: 'Jana Muster <jana@acme.example>', subject, body_snippet: body });

const REJECTED = [
  'Leider müssen wir Ihnen mitteilen, dass wir uns für einen anderen Bewerber entschieden haben.',
  'Wir haben uns für eine andere Kandidatin entschieden.',
  'Nach sorgfältiger Prüfung haben wir uns für andere Bewerberinnen und Bewerber entschieden.',
  'Wir haben uns für jemand anderen entschieden.',
  'Wir haben uns entschieden, den Prozess mit anderen Kandidaten fortzusetzen.',
  'Leider können wir Ihre Bewerbung nicht weiter berücksichtigen.',
  'Leider koennen wir Ihre Bewerbung nicht beruecksichtigen.',
  'Leider haben wir uns für einen anderen Bewerber entschieden, würden uns aber freuen, wenn Sie sich erneut bewerben.',
  'Leider können Sie im weiteren Auswahlverfahren nicht berücksichtigt werden.',
  'Leider können wir Ihre Bewerbung ohne Angabe von Gründen nicht berücksichtigen.',
  'Leider können wir Ihre Bewerbung ohne weitere Begründung nicht berücksichtigen.',
  'Vielen Dank für das nette Gespräch. Leider müssen wir Ihnen absagen.',
  'Leider haben wir keine positive Nachricht für Sie.',
  'Betreffend Ihre Bewerbung müssen wir Ihnen leider absagen.',
  'Die Stelle ist inzwischen besetzt. Wir wünschen Ihnen viel Erfolg bei weiteren Vorstellungsgesprächen.',
  'Wir bedauern, dass wir Sie im weiteren Auswahlverfahren nicht berücksichtigen können.',
  'Deine Bewerbung hat es leider nicht in die engere Auswahl geschafft.',
  'Wir müssen Ihnen leider absagen.',
  'Leider muss ich Ihnen absagen.',
  'Es tut uns leid, Ihnen heute absagen zu müssen.',
  'Leider können wir Ihnen keine positive Rückmeldung geben.',
  'Leider können wir Ihnen kein Angebot machen.',
  'Die Stelle ist inzwischen besetzt.',
  'Die Position wurde intern vergeben.',
  'Leider können wir Ihre Bewerbung für die Position Terminplaner nicht berücksichtigen.',
  'Leider können wir Sie für die Stelle als Terminkoordinatorin nicht berücksichtigen.',
  'Die Stelle als Terminplaner ist inzwischen besetzt.',
  'Leider können wir Ihnen derzeit kein Angebot machen.',
  'Die Stelle ist inzwischen besetzt. Ihre Bewerbung können wir nicht weiter prüfen.',
  'Die Stelle ist inzwischen besetzt. Ihre Bewerbung wird auf keinen Fall weiter geprüft.',
  'Die Stelle ist inzwischen besetzt. Ihre Bewerbung wird keinesfalls weiter geprüft.',
  'Die Stelle ist inzwischen besetzt. Wir wünschen Ihnen viel Erfolg bei Ihren Vorstellungsgesprächen.',
  'Vielen Dank für Ihre Bewerbung. Auch wenn Ihr Profil überzeugt, haben wir uns für einen anderen Kandidaten entschieden.',
  'Wir haben Ihre Bewerbung vom 5. Januar erhalten. Leider können wir Sie nicht berücksichtigen.',
];
for (const body of REJECTED) {
  test(`rejected: ${body}`, () => {
    const reply = classify(body);
    assert.equal(reply.type, 'Rejected');
    assert.equal(reply.suggestedTrackerUpdate, 'Rejected');
    assert.ok(reply.evidence.length > 0);
  });
}

test('a rejection named in the subject is Rejected', () => {
  assert.equal(classify('Guten Tag, anbei unser Schreiben.', 'Absage auf Ihre Bewerbung').type, 'Rejected');
});

const RECEIPTS = [
  'Wir haben Ihre Bewerbung erhalten.',
  'Ihre Bewerbung ist bei uns eingegangen.',
  'Hiermit bestätigen wir den Eingang Ihrer Bewerbung.',
  'Eingangsbestätigung: Wir melden uns in Kürze.',
  'Wir haben Ihre Bewerbung erhalten. Wenn Sie innerhalb von vier Wochen nichts von uns hören, konnten wir Ihre Bewerbung leider nicht berücksichtigen.',
  'Wir haben Ihre Bewerbung erhalten. Bewerbungen per E-Mail können nicht berücksichtigt werden.',
  'Wir haben Ihre Bewerbung erhalten. Sobald die Stelle besetzt ist, melden wir uns.',
  'Wir haben Ihre Bewerbung erhalten. Die Stelle ist noch nicht besetzt.',
];
for (const body of RECEIPTS) {
  test(`receipt: ${body}`, () => {
    const reply = classify(body);
    assert.equal(reply.type, 'Auto-confirmation');
    assert.equal(reply.suggestedTrackerUpdate, 'none');
  });
}

const NEITHER = [
  'Leider müssen wir Ihnen das Gespräch am Montag absagen.',
  'Wir müssen Ihnen den Termin leider absagen.',
  'Bitte teilen Sie uns mit, falls Sie sich für einen anderen Bewerbungsweg entschieden haben.',
  'Haben Sie sich schon für eine andere Stelle entschieden?',
  'Haben Sie sich für einen anderen Bewerbungsweg entschieden?',
  'Wir haben uns noch nicht für einen anderen Bewerber entschieden.',
  'Wir haben uns für einen anderen Bewerber noch nicht entschieden.',
  'Bitte haben Sie Verständnis dafür dass wir unvollständige Unterlagen nicht berücksichtigen.',
  'Wir können Ihnen keine Absage erteilen.',
  'Leider können Sie für einen früheren Gesprächstermin nicht berücksichtigt werden. Ihr vereinbarter Termin bleibt bestehen.',
  'Leider können wir Sie für einen früheren Termin nicht berücksichtigen.',
  'Wir haben noch keine positive Rückmeldung für Sie von der Fachabteilung erhalten und bitten Sie um Geduld.',
  'Bei fehlenden Unterlagen können wir Ihre Bewerbung nicht berücksichtigen.',
  'Ihre Bewerbung kann ohne Angabe der Kennziffer nicht berücksichtigt werden.',
  'Ohne Angabe der Kennziffer kann Ihre Bewerbung nicht berücksichtigt werden.',
  'Ihre Bewerbung kann ohne weitere Nachweise nicht berücksichtigt werden.',
  'Wir haben Ihre Bewerbung erhalten. Bitte senden Sie uns nicht nur Ihren Lebenslauf, sondern auch Ihre Zeugnisse.',
  'Wir haben Ihre Bewerbung erhalten. Bitte senden Sie uns keine Originale, sondern Kopien Ihrer Zeugnisse.',
  'Ihre Bewerbung kann ohne Zeugnisse nicht berücksichtigt werden. Bitte senden Sie diese nach.',
  'Wir müssen Ihnen absagen, aber nur wenn Ihre Unterlagen fehlen.',
  'Leider muss ich Ihnen krankheitsbedingt absagen. Können wir das Gespräch verschieben?',
  'Wir können Ihnen vor Abschluss der Prüfung keine positive Rückmeldung geben.',
  'Die Stelle in Berlin ist besetzt, wir möchten Sie aber gerne für die Stelle in Hamburg zu einem Gespräch einladen.',
  'Es ist noch offen, ob wir uns für einen anderen Kandidaten entschieden haben.',
  'Wir haben Ihre Bewerbung erhalten. Bitte senden Sie uns Ihre Zeugnisse.',
  'Wir haben Ihre Bewerbung erhalten. Senden Sie uns bitte Ihre Zeugnisse.',
  'Wir haben Ihre Bewerbung erhalten. Bitte übersenden Sie uns Ihre Zeugnisse.',
  'Wir haben Ihre Bewerbung erhalten. Bitte lassen Sie uns Ihre Zeugnisse zukommen.',
  'Wir haben Ihre Bewerbung erhalten. Wir bitten Sie, uns Ihre Zeugnisse zu senden.',
  'Wir haben Ihre Bewerbung erhalten. Wir bitten um Zusendung Ihrer Zeugnisse.',
  'Leider können wir den Eingang Ihrer Bewerbung nicht bestätigen.',
  'Leider können wir den Eingang Ihrer Bewerbung und Ihrer Zeugnisse nicht bestätigen.',
  'Wir können Ihnen noch keine positive Rückmeldung geben.',
  'Wir können Ihnen derzeit keine positive Rückmeldung geben.',
  'Derzeit können wir Ihnen keine positive Rückmeldung geben.',
  'Wir können Ihnen zum jetzigen Zeitpunkt keine positive Rückmeldung geben.',
  'Wir haben derzeit keine positive Rückmeldung für Sie.',
  'Die Stelle in Berlin ist besetzt. Ihre Bewerbung für Hamburg prüfen wir weiter.',
  'Die Stelle in Berlin ist besetzt. Ihre Bewerbung für Hamburg wird weiterhin geprüft.',
  'Die Stelle in Berlin ist besetzt. Wir prüfen Ihre Bewerbung für Hamburg weiter.',
  'Die Stelle in Berlin ist besetzt. Viel Erfolg beim Vorstellungsgespräch für Hamburg am 10. Januar 2027.',
  'Die Stelle in Berlin ist besetzt. Viel Erfolg bei Ihren Vorstellungsgesprächen für Hamburg am 10. Januar 2027.',
  'Wir haben noch keine positive Rückmeldung von der Fachabteilung erhalten und bitten Sie um Geduld.',
  `Leider können wir Ihre Bewerbung nicht berücksichtigen${' und auch später'.repeat(60)}, wenn Unterlagen fehlen.`,
  'Leider können wir Ihre Bewerbung nicht berücksichtigen, wenn Unterlagen fehlen.',
  'Wenn Sie nicht passen, können wir Ihre Bewerbung nicht berücksichtigen.',
  'Die Stelle ist ab März zu besetzen.',
  'Bitte haben Sie Verständnis dafür dass wir unvollständige Bewerbungen nicht berücksichtigen.',
  'Unvollständige Bewerbungen können wir nicht berücksichtigen.',
];
for (const body of NEITHER) {
  test(`neither: ${body}`, () => assert.ok(!['Rejected', 'Auto-confirmation'].includes(classify(body).type)));
}

test('a receipt that goes on to invite is an Interview', () => {
  for (const body of [
    'Wir haben Ihre Bewerbung erhalten und möchten Sie gerne zu einem Vorstellungsgespräch einladen.',
    'Ihre Bewerbung ist bei uns eingegangen. Wir laden Sie herzlich zu einem Kennenlerngespräch ein.',
  ]) assert.equal(classify(body).type, 'Interview', body);
});

test('a receipt with an English invitation from an unnamed sender is an Interview', () => {
  const reply = classifyReply({ from: 'noreply@acme.example', subject: 'Ihre Bewerbung als Entwickler', body_snippet: 'Wir haben Ihre Bewerbung erhalten. We invite you to interview.' });
  assert.equal(reply.type, 'Interview');
});

test('a German invitation from an unnamed sender is not filed away as a receipt', () => {
  const reply = classifyReply({ from: 'noreply@acme.example', subject: 'Ihre Bewerbung', body_snippet: 'Wir haben Ihre Bewerbung erhalten. Wir laden Sie herzlich zu einem Kennenlerngespräch ein.' });
  assert.equal(reply.type, 'Unknown');
  assert.equal(reply.suggestedTrackerUpdate, 'Needs Review');
});

test('what the body says counts for a position filled in the subject', () => {
  const subject = 'Die Stelle in Berlin ist besetzt';
  assert.equal(classify('Wir möchten Sie für Hamburg zu einem Gespräch einladen.', subject).type, 'Interview');
  assert.notEqual(classify('Ihre Bewerbung für Hamburg prüfen wir weiter.', subject).type, 'Rejected');
  assert.equal(classify('Vielen Dank für Ihr Interesse.', subject).type, 'Rejected');
});

test('a request in the body outranks a receipt in the subject', () => {
  for (const body_snippet of ['Bitte senden Sie uns Ihre Zeugnisse.', 'Wir haben Ihre Bewerbung erhalten. Bitte senden Sie uns Ihre Zeugnisse.']) {
    const reply = classifyReply({ from: 'noreply@acme.example', subject: 'Eingangsbestätigung', body_snippet });
    assert.equal(reply.suggestedTrackerUpdate, 'Needs Review', body_snippet);
  }
});

test('a long hostile text stays fast', () => {
  const started = performance.now();
  for (const unit of ['ihre bewerbung ', 'ihnen leider ', 'für andere bewerber ', 'die stelle ist ', 'z. b. ', 'sie nicht ']) classify(unit.repeat(8000));
  assert.ok(performance.now() - started < 3000);
});

test('a negation about something else leaves the receipt alone', () => {
  for (const body of [
    'Hiermit bestätigen wir den Eingang Ihrer Bewerbung und benötigen keine weiteren Unterlagen.',
    'Wir haben Ihre Bewerbung erhalten. Wir bitten Sie um Geduld.',
    'Wir haben Ihre Bewerbung erhalten. Wir bitten Sie, von Rückfragen abzusehen.',
  ]) assert.equal(classify(body).type, 'Auto-confirmation', body);
});

test('an older rejection quoted below the reply does not reject', () => {
  const quoted = '> Wir haben uns für einen anderen Bewerber entschieden.';
  assert.equal(classify(`Wir möchten Sie zu einem Vorstellungsgespräch einladen.\n${quoted}`).type, 'Interview');
  assert.equal(classify(`Leider müssen wir Ihnen absagen.\n> Wir laden Sie zu einem Gespräch ein.`).type, 'Rejected');
  // A mail that is nothing but the quote is a forwarded one.
  assert.equal(classify(quoted).type, 'Rejected');
});

test('a possible or a denied rejection is not Rejected', () => {
  for (const body of [
    'Können wir Ihre Bewerbung nicht berücksichtigen, erhalten Sie eine Absage per E-Mail.',
    'Diese Nachricht ist keine Absage auf Ihre Bewerbung. Ihre Bewerbung wird weiterhin geprüft.',
  ]) assert.notEqual(classify(body).type, 'Rejected', body);
  for (const body of [
    'Leider können wir Ihre Bewerbung nicht berücksichtigen, wünschen Ihnen aber alles Gute.',
    'Anbei erhalten Sie unsere Absage auf Ihre Bewerbung.',
  ]) assert.equal(classify(body).type, 'Rejected', body);
});

test('a meeting called off without naming it is not Rejected', () => {
  const body = 'Leider muss ich Ihnen für morgen krankheitsbedingt absagen. Können wir auf nächste Woche verschieben?';
  for (const text of [body, `${body}\n> Wir laden Sie zum Gespräch am 5. Januar ein.`, 'Ich muss Ihnen krankheitsbedingt absagen.']) {
    assert.notEqual(classify(text).type, 'Rejected', text);
  }
});

test('a request not to send anything asks for nothing', () => {
  for (const body of [
    'Wir haben Ihre Bewerbung erhalten. Bitte senden Sie uns keine weiteren Unterlagen.',
    'Wir haben Ihre Bewerbung erhalten. Senden Sie uns bitte keine weiteren Unterlagen.',
    'Wir haben Ihre Bewerbung erhalten. Bitte lassen Sie uns keine weiteren Unterlagen zukommen.',
  ]) assert.equal(classify(body).type, 'Auto-confirmation', body);
  const asked = 'Wir haben Ihre Bewerbung erhalten. Bitte senden Sie uns Ihre Zeugnisse und keine Originale.';
  assert.equal(classify(asked).type, 'Unknown');
});
