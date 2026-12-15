import { extractPdfText } from "../pdf-text.mjs";
import { MAX_CV_SOURCE_CHARS } from "./upload.mjs";

const CV_PDF = {
  maxPages: 30,
  maxChars: MAX_CV_SOURCE_CHARS,
  messages: {
    tooManyPages: "That PDF has more than 30 pages. Upload only your CV pages.",
    tooMuchText: "That CV contains too much text. Upload a shorter CV.",
    noText: "That PDF has no readable text (it may be scanned). Upload the TeX source or paste the CV text instead.",
    password: "That PDF is password protected. Upload an unlocked copy or the TeX source.",
    invalid: "That PDF could not be read. Upload a valid PDF or the TeX source.",
  },
};

/** Extract text locally, without rendering or executing document actions.
 * @param {ArrayBuffer} bytes
 */
export function pdfText(bytes) {
  return extractPdfText(bytes, CV_PDF);
}
