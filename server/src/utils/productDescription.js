import sanitizeHtml from "sanitize-html";

const policy = {
  allowedTags: [
    "p",
    "br",
    "h2",
    "h3",
    "strong",
    "b",
    "em",
    "i",
    "u",
    "ul",
    "ol",
    "li",
    "a",
    "blockquote",
    "s",
    "code",
    "pre",
    "hr",
  ],
  allowedAttributes: { a: ["href"], ol: ["start"] },
  allowedSchemes: ["http", "https", "mailto"],
  allowProtocolRelative: false,
};

export const sanitizeDescription = (value) => sanitizeHtml(value, policy);
export const descriptionText = (value) =>
  sanitizeHtml(value ?? "", {
    allowedTags: [],
    allowedAttributes: {},
    textFilter: (text) => text + " ",
  })
    .replace(/&nbsp;|&#160;|\u00a0/gi, " ")
    .trim();
