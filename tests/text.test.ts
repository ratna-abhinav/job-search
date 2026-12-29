import { describe, expect, it } from "vitest";
import {
  canonical,
  collapse,
  decodeEntities,
  hashJd,
  normalizeTitle,
  parseDate,
  parseLocation,
  stripHtml,
  truncate,
} from "../src/text.js";

describe("decodeEntities", () => {
  it("decodes named and numeric entities", () => {
    expect(decodeEntities("a &amp; b &lt;c&gt; &#39;d&#x27;")).toBe("a & b <c> 'd'");
  });
});

describe("stripHtml", () => {
  it("strips double-encoded ATS bodies", () => {
    expect(stripHtml("&lt;p&gt;Hello &amp;amp; welcome&lt;/p&gt;")).toBe("Hello & welcome");
  });

  it("keeps list structure as bullets", () => {
    const out = stripHtml("<ul><li>Java</li><li>Python</li></ul>");
    expect(out).toContain("- Java");
    expect(out).toContain("- Python");
  });

  it("drops scripts and styles", () => {
    expect(stripHtml("<style>.a{color:red}</style><script>alert(1)</script>Real text")).toBe("Real text");
  });

  it("is idempotent", () => {
    const once = stripHtml("<p>a&nbsp;&nbsp;b</p>");
    expect(stripHtml(once)).toBe(once);
  });
});

describe("truncate", () => {
  it("cuts on a word boundary", () => {
    const out = truncate("alpha beta gamma delta", 12);
    expect(out).toBe("alpha beta");
  });

  it("leaves short text untouched", () => {
    expect(truncate("short", 100)).toBe("short");
  });
});

describe("canonical + hashJd", () => {
  it("ignores whitespace and markup differences", () => {
    const a = hashJd("<p>We need 2+ years.</p>");
    const b = hashJd("We   need 2+ years.");
    expect(a).toBe(b);
  });

  it("changes when content changes", () => {
    expect(hashJd("We need 2+ years.")).not.toBe(hashJd("We need 5+ years."));
  });

  it("canonical is stable", () => {
    expect(canonical("  <b>Hello</b>\n\n  World ")).toBe("hello world");
  });
});

describe("normalizeTitle", () => {
  it("strips req ids, location and remote noise", () => {
    expect(normalizeTitle("Software Engineer (Remote) - Hyderabad - JR123456")).toBe("software engineer");
  });

  it("keeps meaningful seniority tokens", () => {
    expect(normalizeTitle("Senior Software Engineer")).toBe("senior software engineer");
  });

  it("keeps c++ and c#", () => {
    expect(normalizeTitle("C++ Developer")).toBe("c++ developer");
  });
});

describe("parseLocation", () => {
  const cases: Array<[string, { city?: string; isIndia: boolean | null; isRemote: boolean }]> = [
    ["Hyderabad, India", { city: "Hyderabad", isIndia: true, isRemote: false }],
    ["Bengaluru, Karnataka, India", { city: "Bengaluru", isIndia: true, isRemote: false }],
    ["Gurugram", { city: "Gurugram", isIndia: true, isRemote: false }],
    ["Remote - India", { isIndia: true, isRemote: true }],
    ["San Francisco, CA", { isIndia: false, isRemote: false }],
    ["London, United Kingdom", { isIndia: false, isRemote: false }],
    ["Singapore", { isIndia: false, isRemote: false }],
    ["2 Locations", { isIndia: null, isRemote: false }],
    ["", { isIndia: null, isRemote: false }],
  ];

  for (const [input, expected] of cases) {
    it(`parses ${JSON.stringify(input)}`, () => {
      const got = parseLocation(input);
      expect(got.isIndia).toBe(expected.isIndia);
      expect(got.isRemote).toBe(expected.isRemote);
      if (expected.city) expect(got.city).toBe(expected.city);
    });
  }
});

describe("parseDate", () => {
  const now = Date.UTC(2026, 10, 28, 12, 0, 0);

  it("handles ISO", () => {
    expect(parseDate("2026-11-20T10:00:00Z", now)).toBe("2026-11-20T10:00:00.000Z");
  });

  it("handles date-only", () => {
    expect(parseDate("2026-11-20", now)).toBe("2026-11-20T00:00:00.000Z");
  });

  it("handles relative phrasing", () => {
    expect(parseDate("Posted 3 days ago", now)).toBe("2026-11-25T12:00:00.000Z");
  });

  it("handles 'Posted Today'", () => {
    expect(parseDate("Posted Today", now)).toBe("2026-11-28T12:00:00.000Z");
  });

  it("handles '30+ Days Ago'", () => {
    expect(parseDate("Posted 30+ Days Ago", now)).toBe("2026-10-29T12:00:00.000Z");
  });

  it("handles epoch millis", () => {
    expect(parseDate(1_700_000_000_000, now)).toBe("2023-11-14T22:13:20.000Z");
  });

  it("returns undefined for junk", () => {
    expect(parseDate("sometime", now)).toBeUndefined();
    expect(parseDate(undefined, now)).toBeUndefined();
  });
});

describe("collapse", () => {
  it("removes zero-width characters", () => {
    expect(collapse("a\u200Bb\uFEFFc")).toBe("abc");
  });
});
