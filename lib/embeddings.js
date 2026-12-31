const crypto = require('crypto');

const VECTOR_INDEX_NAME = 'tools_vector_index';

function voyageApiKey() {
  return String(process.env.VOYAGE_API_KEY || '').trim();
}

function voyageModel() {
  return String(process.env.VOYAGE_MODEL || '').trim() || 'voyage-4-lite';
}

function voyageDimensions() {
  return Number(process.env.VOYAGE_DIMENSIONS) || 512;
}

function voyageEmbeddingsUrl() {
  return String(process.env.VOYAGE_EMBEDDINGS_URL || '').trim() || 'https://ai.mongodb.com/v1/embeddings';
}

function toolFullDescription(tool) {
  const creators = Array.isArray(tool.creators) ? tool.creators.join(', ') : tool.creators || tool.owner || '';
  return [tool.title, tool.description, creators, tool.purpose]
    .map(part => String(part || '').trim())
    .filter(Boolean)
    .join(' ');
}

function toolEmbeddingText(tool) {
  return String(tool.fullDescription || toolFullDescription(tool)).trim();
}

function toolEmbeddingHash(tool) {
  return crypto.createHash('sha256').update(`${voyageModel()}\n${voyageDimensions()}\n${toolEmbeddingText(tool)}`).digest('hex');
}

async function embedTexts(texts, inputType) {
  const apiKey = voyageApiKey();
  if (!apiKey) {
    throw new Error('VOYAGE_API_KEY is not set. Add it to .env and restart the portal.');
  }
  const inputs = texts.map(text => String(text || '').trim()).filter(Boolean);
  if (!inputs.length) return [];
  const dimensions = voyageDimensions();
  const response = await fetch(voyageEmbeddingsUrl(), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      input: inputs,
      model: voyageModel(),
      input_type: inputType,
      output_dimension: dimensions,
    }),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = payload && (payload.detail || payload.message || payload.error);
    const message = typeof detail === 'string' ? detail : detail && typeof detail.message === 'string' ? detail.message : 'The embedding endpoint could not embed that text.';
    throw new Error(message);
  }
  const vectors = (payload && payload.data || [])
    .slice()
    .sort((a, b) => a.index - b.index)
    .map(item => item.embedding);
  if (vectors.length !== inputs.length || vectors.some(vector => !Array.isArray(vector) || vector.length !== dimensions)) {
    throw new Error('Voyage returned an unexpected embedding.');
  }
  return vectors;
}

function vectorSearchIndexDefinition() {
  return {
    fields: [
      {
        type: 'vector',
        path: 'embedding',
        numDimensions: voyageDimensions(),
        similarity: 'cosine',
      },
      { type: 'filter', path: 'isOldVersion' },
    ],
  };
}

module.exports = {
  voyageModel,
  voyageDimensions,
  VECTOR_INDEX_NAME,
  toolFullDescription,
  toolEmbeddingText,
  toolEmbeddingHash,
  embedTexts,
  vectorSearchIndexDefinition,
};
