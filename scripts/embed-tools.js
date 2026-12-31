const path = require('path');
const dotenv = require('dotenv');
const { MongoClient } = require('mongodb');

dotenv.config({ path: process.env.PORTAL_ENV_FILE || path.join(__dirname, '..', '.env') });
const {
  voyageModel,
  VECTOR_INDEX_NAME,
  toolFullDescription,
  toolEmbeddingText,
  toolEmbeddingHash,
  embedTexts,
  vectorSearchIndexDefinition,
} = require('../lib/embeddings');

const MONGODB_URI = String(process.env.MONGODB_URI || '').trim();
const MONGODB_DB = String(process.env.MONGODB_DB || '').trim() || 'sa_field_tools';

async function ensureVectorIndex(collection) {
  const existing = await collection.listSearchIndexes(VECTOR_INDEX_NAME).toArray();
  if (existing.length) {
    console.log(`Vector index ${VECTOR_INDEX_NAME} already exists.`);
    return;
  }
  await collection.createSearchIndex({
    name: VECTOR_INDEX_NAME,
    type: 'vectorSearch',
    definition: vectorSearchIndexDefinition(),
  });
  console.log(`Created vector index ${VECTOR_INDEX_NAME}. Atlas may take a minute before searches use it.`);
}

async function main() {
  if (!MONGODB_URI) throw new Error('Set MONGODB_URI in .env before embedding tools.');
  const client = new MongoClient(MONGODB_URI);
  await client.connect();
  try {
    const collection = client.db(MONGODB_DB).collection('tools');
    const tools = await collection.find(
      { isOldVersion: { $ne: true } },
      { projection: { embedding: 0 } },
    ).toArray();
    const pending = tools.filter(tool => toolEmbeddingText(tool) && tool.embeddingTextHash !== toolEmbeddingHash(tool));
    console.log(`${pending.length} of ${tools.length} current tools need embeddings with ${voyageModel()}.`);
    for (let index = 0; index < pending.length; index += 32) {
      const batch = pending.slice(index, index + 32);
      const vectors = await embedTexts(batch.map(toolEmbeddingText), 'document');
      await Promise.all(batch.map((tool, offset) => collection.updateOne(
        { _id: tool._id },
        { $set: {
          fullDescription: toolFullDescription(tool),
          embedding: vectors[offset],
          embeddingModel: voyageModel(),
          embeddingTextHash: toolEmbeddingHash(tool),
        } },
      )));
      console.log(`Embedded ${Math.min(index + batch.length, pending.length)} of ${pending.length}.`);
    }
    await ensureVectorIndex(collection);
  } finally {
    await client.close();
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
