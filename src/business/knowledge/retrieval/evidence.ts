import type { KnowledgeCandidate } from '../ports/ports.js';
import type { Evidence } from '../domain/models.js';

export function evidenceFrom(candidate: KnowledgeCandidate): Evidence {
  const { document: d, chunk: c } = candidate;

  return {
    documentVersionId: d.id,
    chunkId: c.id,
    text: c.text,
    title: d.title,
    sourceType: d.sourceType,
    publishedAt: d.publishedAt,
    originalUrl: d.canonicalUrl,
    location: {
      ...c.location,
      sectionPath: [...c.location.sectionPath],
    },
  };
}
