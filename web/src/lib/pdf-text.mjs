// A PDF's text layer, read locally with pdf.js. Nothing is rendered and no
// document action runs: pdf.js parses the file and hands back the text items
// of each page, which is all a CV or a job description needs.
//
// Shared by the CV upload (cv/pdf-text.mjs) and the job description upload
// (jd-extract.mjs). Each caller sets its own page and text limits and its own
// wording, because the way out differs ("upload the TeX source" for a CV,
// "paste the posting text" for a job description).
//
// pdf.js parses on the calling thread in Node, so a timer here could not stop
// a slow document. The job description upload runs this in a child process
// it can kill (jd-extract.mjs); a caller that needs a time limit does the same.

/**
 * @typedef {object} PdfTextMessages
 * @property {string} tooManyPages
 * @property {string} tooMuchText
 * @property {string} noText
 * @property {string} password
 * @property {string} invalid
 * @property {string} [unavailable]  When set, a pdf.js that fails to load
 *   becomes this message instead of the loader's own error.
 */

/**
 * @typedef {object} PdfTextOptions
 * @property {number} maxPages
 * @property {number} maxChars
 * @property {PdfTextMessages} messages
 * @property {() => Promise<{ getDocument: Function }>} [load]  Test seam.
 */

const loadPdfJs = () => import("pdfjs-dist/legacy/build/pdf.mjs");

/**
 * @param {ArrayBuffer | Uint8Array} bytes
 * @param {PdfTextOptions} options
 * @returns {Promise<string>} The trimmed text. Every refusal is a thrown Error
 *   whose message is one of `options.messages`.
 */
export async function extractPdfText(bytes, { maxPages, maxChars, messages, load = loadPdfJs }) {
  let getDocument;
  try {
    ({ getDocument } = await load());
  } catch (error) {
    if (messages.unavailable) throw new Error(messages.unavailable);
    throw error;
  }
  const task = getDocument({ data: new Uint8Array(bytes), useSystemFonts: true, stopAtErrors: true, verbosity: 0 });
  try {
    const pdf = await task.promise;
    if (pdf.numPages > maxPages) throw new Error(messages.tooManyPages);
    let text = "";
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const { items } = await page.getTextContent();
      text += items.map((item) => "str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "").join("") + "\n\n";
      page.cleanup();
      if (text.length > maxChars) throw new Error(messages.tooMuchText);
    }
    if (!text.trim()) throw new Error(messages.noText);
    return text.trim();
  } catch (error) {
    if (error?.name === "PasswordException") throw new Error(messages.password);
    if (error?.name === "InvalidPDFException") throw new Error(messages.invalid);
    throw error;
  } finally {
    await task.destroy();
  }
}
