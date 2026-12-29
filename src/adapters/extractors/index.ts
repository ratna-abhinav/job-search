/**
 * HTML extractor registry.
 *
 * Importing this module registers every best-effort extractor. Add a new site
 * by dropping a file here and importing it — no other wiring needed.
 */
import "./google.js";
import "./deshaw.js";
import "./alphagrep.js";
import "./blocked.js";