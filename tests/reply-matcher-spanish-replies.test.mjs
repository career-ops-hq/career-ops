// tests/reply-matcher-spanish-replies.test.mjs: classifyReply() reads a rejection
// or a receipt written in Spanish.
//
// Both came out Unknown / Needs Review, so reply-watch proposed no tracker update
// for a rejection and asked the user to read every receipt. A wrong Rejected can
// close a live application and a wrong receipt hides a message, so most cases
// here are replies that must stay with the user.
import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyReply } from '../reply-matcher.mjs';

const classify = (body, subject = 'Tu candidatura en Acme') => classifyReply({ from: 'rrhh@acme.example', subject, body_snippet: body });

const REJECTED = [
  'Lamentamos comunicarte que hemos decidido no continuar con tu candidatura.',
  'Hemos decidido, lamentablemente, no seguir adelante con tu candidatura en este momento.',
  'Se ha decidido no continuar con su candidatura.',
  'El equipo de selección de Acme ha decidido no continuar con tu candidatura.',
  'Lamentamos informarte de que no seguiremos adelante con tu candidatura.',
  'Tras valorar tu candidatura, no vamos a continuar con tu proceso de selección.',
  'En esta ocasión hemos decidido seguir adelante con otros candidatos.',
  'Hemos decidido continuar el proceso con otros perfiles que se ajustan más a lo que buscamos.',
  'Finalmente hemos seleccionado a otra persona cuyo perfil se ajusta mejor.',
  'Nos hemos decantado por otro candidato. Gracias por tu tiempo.',
  'Lamentablemente no has sido seleccionado/a para el puesto de Desarrollador/a Java.',
  'No has sido la persona elegida para este puesto.',
  'Lamentamos informarle de que, en esta ocasión, no ha sido seleccionado para el puesto.',
  'Tu candidatura para el puesto de Backend Developer (Madrid) no ha sido seleccionada.',
  'Tu candidatura no pasará a la siguiente fase.',
  'Tu candidatura, lamentablemente, no ha sido seleccionada.',
  'Tu candidatura a la oferta Programador Java ha sido descartada por la empresa.',
  'Has sido descartado del proceso de selección.',
  'Hemos descartado tu candidatura para esta vacante.',
  'Si bien tu perfil es muy interesante, hemos decidido continuar con otros candidatos.',
  'Aunque has superado la prueba técnica, hemos decidido continuar con otros candidatos.',
  'Esta vez sí hemos decidido no continuar con tu candidatura.',
  'El Sr. López nos confirma que no has sido seleccionado.',
  'No has sido seleccionado, pero si surge otra vacante te avisaremos.',
  'No has sido seleccionado, pero guardaremos tu CV para futuras ofertas.',
  'No has sido seleccionado. Tu perfil sigue activo en nuestra base de datos.',
  'No has sido seleccionado. Por favor, completa esta encuesta.',
  'No has sido seleccionado. Tu candidatura ya no está en revisión.',
  'No has sido seleccionado. Tu candidatura no continúa en el proceso.',
  'No has sido seleccionado. Pero mantendremos tu CV en nuestra base de datos.',
  'No has sido seleccionado. Pero conservaremos tu candidatura en nuestra base de datos.',
  'No has sido seleccionado. Pero te deseamos mucha suerte.',
  'No has sido seleccionado. No obstante, guardaremos tu CV para futuras ofertas.',
  'No has sido seleccionado. Sin embargo, te animamos a visitar nuestra web.',
  'No has sido seleccionado. Pero agradecemos tu interés.',
  'Actualmente recibimos muchas candidaturas y hemos decidido no continuar con tu candidatura.',
  'Ha sido un placer conocerte, pero hemos decidido no continuar con tu candidatura.',
  'Hemos recibido tu candidatura. Tras revisarla, hemos decidido no continuar con tu candidatura.',
  'Hola Ana,\n\nLamentamos comunicarte que no has\nsido seleccionada.\n\nUn saludo,\nEquipo de Talento',
];
test('a Spanish rejection is Rejected, with or without its accents composed', () => {
  for (const text of REJECTED) {
    for (const body of [text, text.normalize('NFD')]) {
      const reply = classify(body);
      assert.equal(reply.type, 'Rejected', body);
      assert.equal(reply.suggestedTrackerUpdate, 'Rejected', body);
      assert.ok(reply.evidence.length > 0, body);
    }
  }
});

const RECEIPTS = [
  'Hemos recibido tu candidatura correctamente y la revisaremos en breve.',
  'Hemos recibido tu CV. Gracias.',
  'Tu candidatura se ha enviado a Acme. Te avisaremos si hay novedades.',
  'Te has inscrito correctamente en la oferta Programador Java.',
  'Hemos recibido tu candidatura. Si no te contactamos en 15 días, entiende que no has sido seleccionado.',
  'Hemos recibido tu candidatura. Si no recibes respuesta en 15 días, tu candidatura ha sido descartada.',
  'Hemos recibido tu candidatura. Pasadas dos semanas sin noticias, considera que no has sido seleccionado.',
  'Hemos recibido tu candidatura. Si tu perfil encaja, te llamaremos para una entrevista.',
  'Hemos recibido tu candidatura. Debido al volumen no podemos responder a todos.',
  'Hemos recibido tu candidatura. ¿Tienes dudas? Consulta nuestra web.',
  'Estimado candidato: Hemos recibido correctamente su candidatura. Revisaremos su perfil en los próximos días. Este es un correo automático, por favor no responda. Atentamente, Acme S.L.',
  'Hola Ana,\n\nGracias por tu interés en Acme. Hemos recibido tu candidatura para el puesto de Desarrollador Java.\n\nNuestro equipo la revisará y, si tu perfil encaja con lo que buscamos, nos pondremos en contacto contigo.\n\nUn saludo,\nEquipo de Talento de Acme',
];
test('a Spanish receipt is an Auto-confirmation, even with its conditional wording', () => {
  for (const body of [...RECEIPTS, 'Hola Martín: hemos recibido tu candidatura en Álvarez. Un saludo.'].flatMap((text) => [text, text.normalize('NFD')])) {
    const reply = classify(body);
    assert.equal(reply.type, 'Auto-confirmation', body);
    assert.equal(reply.suggestedTrackerUpdate, 'none', body);
  }
});

const NOT_A_REJECTION = {
  'a condition': [
    'Si no te contactamos en 15 días, entiende que no has sido seleccionado.',
    'Transcurridos 15 días, no has sido seleccionado.',
    'Te avisaremos tanto si has sido seleccionado como si tu candidatura ha sido descartada.',
    'Hemos decidido no continuar con tu candidatura, salvo que nos envíes el título.',
    `No has sido seleccionado${' para el puesto de la oferta'.repeat(30)} si falta el título.`,
  ],
  'no decision yet': [
    'Todavía no has sido seleccionado, el proceso sigue abierto.',
    'No has sido seleccionado aún.',
    'De momento no has sido seleccionado.',
    'Por ahora, no has sido seleccionado.',
    'De momento, tu candidatura no ha sido seleccionada.',
    'No has sido seleccionado, por ahora.',
    'Por ahora, te informamos de que no has sido seleccionado.',
    'Por el momento no seguiremos adelante con tu candidatura.',
    'Aún no hemos decidido si continuar con otros candidatos.',
    'No has sido seleccionado. Estás en la lista de espera.',
  ],
  'a negation': [
    'Tu candidatura no ha sido descartada.',
    'Tu candidatura nunca ha sido descartada.',
    'Jamás has sido descartado.',
    'Jamás hemos descartado tu candidatura.',
    'Jamás hemos decidido no continuar con tu candidatura.',
    'Tu candidatura para Backend tampoco ha sido rechazada.',
    'No hemos seleccionado a otro candidato.',
    'El equipo no ha decidido continuar con otros candidatos.',
    'La empresa nunca ha decidido continuar con otros candidatos.',
    'El equipo de selección tampoco ha decidido no continuar con tu candidatura.',
    'En ningún momento has sido descartado.',
    'Nunca hemos decidido no continuar con tu candidatura.',
  ],
  'a question, or wording that is only reported': [
    '¿Por qué no has sido seleccionado?',
    'El mensaje "no has sido seleccionado" era erróneo.',
    'Según nuestro sistema tu candidatura ha sido descartada, pero no es así.',
    'Creía que has sido descartado, pero veo que no.',
  ],
  'the reader who withdraws': [
    'Nos confirmas que has decidido no continuar con tu candidatura.',
    'Confirmamos que ha decidido no continuar con su candidatura.',
  ],
  'something other than the application': [
    'Le informamos de que la fecha no ha sido seleccionada.',
    'Tu candidatura está completa y la fecha de la entrevista no ha sido seleccionada.',
    'No has sido seleccionado para la franja de las 10:00, te proponemos las 12:00.',
    'Tu solicitud de cambio de fecha ha sido rechazada.',
    'Tu candidatura sustituye a la que ha sido descartada.',
    'Hemos seleccionado a otra persona de nuestro equipo para acompañarte en el proceso.',
    'Lamentamos tener que cancelar la entrevista del lunes.',
  ],
  'something still open': [
    'No has sido seleccionado para Madrid, pero nos gustaría invitarte a una entrevista para Barcelona.',
    'No has sido seleccionado para el puesto. Has sido seleccionado para otro equipo.',
    'No has sido seleccionado para la vacante. Tu candidatura para Valencia sigue en proceso.',
    'Tu candidatura para Madrid ha sido descartada. Tu candidatura para Valencia está en revisión.',
    'No has sido seleccionado. Pero mantendremos tu candidatura abierta.',
    'No has sido seleccionado. Mantendremos tu candidatura abierta.',
    'No has sido seleccionado. Seguimos contando contigo.',
    'No has sido seleccionado. Pero mantendremos tu perfil en el proceso.',
    'No has sido seleccionado. Pero te animamos a continuar con el proceso.',
    'No has sido seleccionado. Pero deseamos seguir contando contigo.',
    'No has sido seleccionado. Tenemos otra vacante que encaja contigo, ¿te interesa?',
    'Hemos decidido no continuar con tu candidatura en esta oferta; en su lugar queremos verte para Data.',
    'Hemos decidido no continuar con tu candidatura para el puesto senior, pero te ofrecemos el puesto junior.',
    'Hemos decidido seguir adelante contigo y con otros dos candidatos.',
    'Hemos decidido continuar con otros candidatos, además de ti.',
    'No has sido seleccionado para el puesto senior. Te ofrecemos el puesto junior y guardaremos tu CV para futuras oportunidades.',
    'No has sido seleccionado para el puesto. Te ofrecemos un contrato en un equipo con mucho futuro.',
  ],
  'wording left to the user on purpose': [
    'El puesto ya ha sido cubierto.',
    'Tu perfil no encaja en Backend, pero creemos que encaja en Frontend.',
    'No podemos continuar con tu candidatura porque falta tu CV.',
  ],
};
for (const [name, bodies] of Object.entries(NOT_A_REJECTION)) {
  test(`not a Spanish rejection: ${name}`, () => {
    for (const body of bodies) assert.equal(classify(body).suggestedTrackerUpdate, 'Needs Review', body);
  });
}

test('a receipt that says anything else stays with the user', () => {
  for (const rest of [
    '¡Enhorabuena, el puesto es tuyo!',
    'Te ofrecemos el puesto.',
    'Marta te escribirá mañana para concretar los detalles.',
    'Nos pondremos en contacto contigo el 12 de enero a las 10:00.',
    'Nos gustaría hablar contigo el martes.',
    '¿Hablamos mañana?',
    'Te invitamos a una entrevista el martes.',
    'Por favor, envíanos tu expediente.',
    'Por favor, responde a este correo.',
    'Lamentablemente tu perfil no encaja.',
    'La vacante ya no está disponible.',
    'Si quieres avanzar, reserva una hora aquí: https://acme.example/x',
    'Si no recibimos tu CV en dos días, no contactaremos contigo.',
    'Si no respondes en dos días, tu candidatura ha sido descartada.',
    '¿Puedes enviarnos tu expediente para resolver las dudas?',
    '¿Tienes dudas sobre la entrevista del martes?',
  ]) assert.equal(classify(`Hemos recibido tu candidatura. ${rest}`).suggestedTrackerUpdate, 'Needs Review', rest);
  for (const body of ['No hemos recibido tu candidatura.', 'Hemos recibido tu candidatura fuera de plazo.', 'Gracias por tu candidatura.',
    'Tu candidatura está incompleta aunque el CV fue recibido.']) {
    assert.equal(classify(body).suggestedTrackerUpdate, 'Needs Review', body);
  }
});

test('the subject counts when it is new, not when a reply kept it', () => {
  assert.equal(classify('Adjuntamos nuestra respuesta.', 'Tu candidatura ha sido descartada').type, 'Rejected');
  assert.equal(classify('Gracias por tu interés en Acme.', 'Hemos recibido tu candidatura').type, 'Auto-confirmation');
  assert.equal(classify('Envíanos tu expediente.', 'Hemos recibido tu candidatura').type, 'Unknown');
  assert.equal(classify('Hemos recibido tu candidatura.', 'Confirmación de candidatura').type, 'Auto-confirmation');
  for (const subject of ['Entrevista con Acme', 'Por favor, envíanos tu expediente', 'Te ofrecemos el puesto']) {
    assert.equal(classify('Hemos recibido tu candidatura.', subject).type, 'Unknown', subject);
  }
  assert.equal(classify('Te escribe Marta mañana.', 'RE: No has sido seleccionado').type, 'Unknown');
  assert.equal(classify('Te escribe Marta mañana.', 'RV: Hemos recibido tu candidatura').type, 'Unknown');
});

test('the message quoted below a reply is not read', () => {
  const quoted = 'El lun, 4 ene 2027, Acme escribió:';
  assert.equal(classify(`Perdona, seguimos contigo. ${quoted} No has sido seleccionado.`).type, 'Unknown');
  for (const body of ['Gracias por avisarnos.\n> No has sido seleccionado.', 'Perdona, seguimos contigo.\n> No has sido seleccionado.', 'Hola.\r\n>> Hemos recibido tu candidatura.']) {
    assert.equal(classify(body).type, 'Unknown', body);
  }
  assert.equal(classify('No has sido seleccionado.\n\n> Hola, ¿hay novedades?').type, 'Rejected');
  // Taking the quoted line out does not cut the sentence around it.
  for (const end of ['\n', '\r\n']) {
    assert.equal(classify(['Si no respondes', '> texto anterior', '> y más', 'no has sido seleccionado.'].join(end)).type, 'Unknown');
  }
  assert.equal(classify(`Te llamo luego. ${quoted} Hemos recibido tu candidatura.`).type, 'Unknown');
});

test('an invitation next to a Spanish receipt is still an Interview', () => {
  assert.equal(classify('Hemos recibido tu candidatura. We invite you to interview.').type, 'Interview');
  assert.equal(classifyReply({ from: 'a@acme.example', subject: '', body_snippet: 'Hemos recibido tu candidatura.', signal: 'interview_invite' }).type, 'Interview');
});

test('a long hostile reply costs linear time', () => {
  const time = (text) => {
    const started = performance.now();
    classify(text);
    return performance.now() - started;
  };
  for (const unit of ['tu candidatura en ', 'no has sido seleccionado. ', 'hemos recibido tu candidatura. ', 'de Ana ', 'Hola ', '. ', '\n']) {
    const build = (n) => `Hemos recibido tu candidatura. ${unit.repeat(Math.ceil(n / unit.length))} pero no`;
    const small = Math.max(time(build(6000)), 1);
    const large = time(build(60000));
    // Ten times the text may take ten times as long, not a hundred.
    assert.ok(large < 1000 || large / small < 40, `${JSON.stringify(unit)}: ${Math.round(small)} ms, then ${Math.round(large)} ms`);
  }
});

test('a live invitation or offer in another language outranks a Spanish refusal', () => {
  const refusal = 'No has sido seleccionado para el puesto senior.';
  assert.equal(classify(`${refusal} We invite you to interview for the junior role.`).type, 'Interview');
  assert.equal(classify(`${refusal} We are pleased to offer you the junior role.`).type, 'Offer');
  assert.equal(classify(`${refusal} We will not invite you to interview.`).type, 'Rejected');
  assert.equal(classify(`${refusal}\n> We invite you to interview.`).type, 'Rejected');
});

test('a rejection or a receipt inside quotation marks is not the message', () => {
  for (const [open, close] of [['«', '»'], ['“', '”'], ['"', '"'], ["'", "'"]]) {
    for (const text of ['Lamentablemente, no has sido seleccionado. Gracias por tu tiempo.', 'Hola.\n\nNo has sido seleccionado.\n\nUn saludo.', 'Hemos recibido tu candidatura. Gracias.']) {
      const body = `Ejemplo: ${open}${text}${close}`;
      assert.equal(classify(body).type, 'Unknown', body);
    }
  }
  assert.equal(classify('Tu candidatura para «Backend Developer» ha sido descartada.').type, 'Rejected');
  // What a quotation offers still counts against a rejection.
  assert.equal(classify('No has sido seleccionado. Mi jefa dice: «Te ofrecemos otro puesto».').type, 'Unknown');
});

test('a name in a receipt ends with its line', () => {
  for (const body of ['Hola Ana,\n\nAdjunta tu CV.\n\nHemos recibido tu candidatura.', 'Hola Ana, Adjunta tu CV. Hemos recibido tu candidatura.', 'Hemos recibido tu candidatura.\nUn saludo,\nAna\nAdjunta tu CV.']) {
    assert.equal(classify(body).type, 'Unknown', body);
  }
  assert.equal(classify('Hola Ana María,\n\nHemos recibido tu candidatura.\n\nUn saludo,\nMarta López').type, 'Auto-confirmation');
});

test('the evidence of a rejection reads as the message does', () => {
  assert.deepEqual(classify('Tu candidatura para «Backend Developer» ha sido descartada.').evidence, ['tu candidatura para «backend developer» ha sido descartada']);
});
