import katex from "katex";
import createDOMPurify from "dompurify";
import { setDomPurify, setKatexEngine } from "./rendering-core.js";
setKatexEngine(katex);
if (typeof window === "undefined") {
  const { JSDOM } = await import("jsdom");
  setDomPurify(createDOMPurify(new JSDOM("").window));
}
export * from "./rendering-core.js";
