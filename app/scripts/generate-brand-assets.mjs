import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const kit = join(here, '..', '..', 'assets', 'palmpc-brand-kit');
const outDir = join(here, '..', 'src', 'assets');
const outFile = join(outDir, 'brand.ts');

function readFolder(folder) {
  const result = {};
  for (const file of readdirSync(folder).sort()) {
    if (!file.endsWith('.svg')) {
      continue;
    }
    const name = file.replace(/\.svg$/, '');
    result[name] = readFileSync(join(folder, file), 'utf8').replace(/\s*\n\s*/g, ' ').trim();
  }
  return result;
}

const icons = readFolder(join(kit, 'icons'));
const illustrations = readFolder(join(kit, 'illustrations'));
const logos = readFolder(join(kit, 'logo'));

const body = `// AUTO-GENERATED from assets/palmpc-brand-kit. Do not edit by hand.
// Run \`node scripts/generate-brand-assets.mjs\` after changing the brand kit.

export const brandIcons = ${JSON.stringify(icons, null, 2)} as const;
export type BrandIconName = keyof typeof brandIcons;

export const brandIllustrations = ${JSON.stringify(illustrations, null, 2)} as const;
export type BrandArtName = keyof typeof brandIllustrations;

export const brandLogos = ${JSON.stringify(logos, null, 2)} as const;
export type BrandLogoName = keyof typeof brandLogos;
`;

mkdirSync(outDir, { recursive: true });
writeFileSync(outFile, body);
console.log(`wrote ${outFile} (${Object.keys(icons).length} icons, ${Object.keys(illustrations).length} illustrations, ${Object.keys(logos).length} logos)`);
