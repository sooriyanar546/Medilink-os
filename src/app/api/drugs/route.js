import drugs from '@/data/drugs.json';
import { guarded, ok } from '@/lib/http';

// GET /api/drugs?q=para — autocomplete (min 2 chars, max 15 hits; names starting with q rank first)
export const GET = guarded(['DOCTOR'], async (request) => {
  const q = (new URL(request.url).searchParams.get('q') || '').trim().toLowerCase();
  if (q.length < 2) return ok([]);
  const hits = drugs.drugs
    .filter((d) => d.name.toLowerCase().includes(q))
    .sort((a, b) => (b.name.toLowerCase().startsWith(q) - a.name.toLowerCase().startsWith(q)) || a.name.localeCompare(b.name))
    .slice(0, 15);
  return ok(hits);
});
