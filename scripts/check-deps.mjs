import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize, relative, resolve } from "node:path";

const ROOT = resolve(".");
const IMPORT_RE =
  /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;

const FORBIDDEN_LAYER_EDGES = [
  ["src/domain/", "src/services/"],
  ["src/domain/", "src/components/"],
  ["src/lib/", "src/services/"],
  ["src/lib/", "src/components/"],
];

function walk(dir, acc = []) {
  if (!existsSync(dir)) return acc;
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".git" || name === "dist") continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, acc);
    else if (/\.(ts|tsx|mjs)$/.test(name)) acc.push(full);
  }
  return acc;
}

function resolveImport(fromFile, spec) {
  const base = normalize(join(dirname(fromFile), spec));
  for (const cand of [base, `${base}.ts`, `${base}.tsx`, `${base}.mjs`, join(base, "index.ts")]) {
    if (existsSync(cand) && statSync(cand).isFile()) return relative(ROOT, cand).replaceAll("\\", "/");
  }
  return null;
}

const files = walk(join(ROOT, "src"));
const errors = [];

for (const file of files) {
  const rel = relative(ROOT, file).replaceAll("\\", "/");
  const text = readFileSync(file, "utf8");
  for (const m of text.matchAll(IMPORT_RE)) {
    const spec = m[1] || m[2];
    if (!spec || !spec.startsWith(".")) continue;
    const target = resolveImport(file, spec);
    if (!target) {
      errors.push(`Unresolved relative import in ${rel}: ${spec}`);
      continue;
    }
    for (const [srcPrefix, badPrefix] of FORBIDDEN_LAYER_EDGES) {
      if (rel.startsWith(srcPrefix) && target.startsWith(badPrefix)) {
        errors.push(`Forbidden layer edge: ${rel} -> ${target}`);
      }
    }
  }
}

if (errors.length) {
  console.error("Dependency boundary check failed:\n- " + errors.join("\n- "));
  process.exit(1);
}
console.log(`Dependency boundaries OK (${files.length} source files checked).`);
