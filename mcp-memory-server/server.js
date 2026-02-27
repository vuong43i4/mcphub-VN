import { promises as fs } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { randomUUID } from 'node:crypto';

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

const STORE_PATH = process.env.MCP_MEMORY_FILE || '/data/memory-store.json';
const MAX_ITEMS = Number(process.env.MCP_MEMORY_MAX_ITEMS || 20000);

const withDeviceSchema = z.object({
  device_id: z.string().trim().min(1)
});

const putSchema = withDeviceSchema.extend({
  namespace: z.string().trim().min(1).default('default'),
  key: z.string().trim().min(1),
  value: z.string().trim().min(1),
  tags: z.array(z.string().trim().min(1)).optional()
});

const getSchema = withDeviceSchema.extend({
  namespace: z.string().trim().min(1).default('default'),
  key: z.string().trim().min(1)
});

const deleteSchema = withDeviceSchema.extend({
  namespace: z.string().trim().min(1).default('default'),
  key: z.string().trim().min(1)
});

const searchSchema = withDeviceSchema.extend({
  namespace: z.string().trim().min(1).default('default'),
  query: z.string().trim().min(1),
  limit: z.number().int().positive().max(100).default(20)
});

const listSchema = withDeviceSchema.extend({
  namespace: z.string().trim().min(1).default('default'),
  limit: z.number().int().positive().max(200).default(50)
});

async function ensureStoreFile(filePath) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  try {
    await fs.access(filePath);
  } catch {
    await fs.writeFile(filePath, JSON.stringify({ items: [] }, null, 2), 'utf8');
  }
}

async function readStore() {
  await ensureStoreFile(STORE_PATH);
  const raw = await fs.readFile(STORE_PATH, 'utf8');

  try {
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.items)) {
      return { items: [] };
    }

    return parsed;
  } catch {
    return { items: [] };
  }
}

async function writeStore(store) {
  const normalized = {
    items: Array.isArray(store.items) ? store.items.slice(-MAX_ITEMS) : []
  };
  await fs.writeFile(STORE_PATH, JSON.stringify(normalized, null, 2), 'utf8');
}

function rankText(text, query) {
  const normalizedText = String(text || '').toLowerCase();
  const normalizedQuery = query.toLowerCase();

  if (normalizedText === normalizedQuery) return 100;
  if (normalizedText.includes(normalizedQuery)) return 80;

  const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
  let score = 0;
  for (const token of tokens) {
    if (normalizedText.includes(token)) score += 10;
  }
  return score;
}

function isSameSlot(item, payload) {
  return (
    item.device_id === payload.device_id &&
    item.namespace === payload.namespace &&
    item.key === payload.key
  );
}

const server = new Server(
  {
    name: 'xiaozhi-long-term-memory',
    version: '1.1.0'
  },
  {
    capabilities: {
      tools: {}
    }
  }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'memory_put',
      description: 'Lưu hoặc cập nhật bộ nhớ dài hạn theo device_id + namespace + key.',
      inputSchema: {
        type: 'object',
        properties: {
          device_id: { type: 'string', description: 'ID thiết bị/user, dùng để tách vùng nhớ riêng.' },
          namespace: { type: 'string', description: 'Nhóm bộ nhớ, ví dụ: profile, chat, preference.' },
          key: { type: 'string', description: 'Khóa định danh duy nhất trong mỗi thiết bị.' },
          value: { type: 'string', description: 'Nội dung cần lưu.' },
          tags: { type: 'array', items: { type: 'string' }, description: 'Tag để tìm kiếm nhanh.' }
        },
        required: ['device_id', 'key', 'value']
      }
    },
    {
      name: 'memory_get',
      description: 'Lấy nội dung bộ nhớ theo device_id + namespace + key.',
      inputSchema: {
        type: 'object',
        properties: {
          device_id: { type: 'string' },
          namespace: { type: 'string' },
          key: { type: 'string' }
        },
        required: ['device_id', 'key']
      }
    },
    {
      name: 'memory_search',
      description: 'Tìm bộ nhớ theo query trong key/value/tags, chỉ trong vùng của thiết bị.',
      inputSchema: {
        type: 'object',
        properties: {
          device_id: { type: 'string' },
          namespace: { type: 'string' },
          query: { type: 'string' },
          limit: { type: 'number', minimum: 1, maximum: 100 }
        },
        required: ['device_id', 'query']
      }
    },
    {
      name: 'memory_delete',
      description: 'Xóa bộ nhớ theo device_id + namespace + key.',
      inputSchema: {
        type: 'object',
        properties: {
          device_id: { type: 'string' },
          namespace: { type: 'string' },
          key: { type: 'string' }
        },
        required: ['device_id', 'key']
      }
    },
    {
      name: 'memory_list_recent',
      description: 'Liệt kê bản ghi mới cập nhật gần đây của đúng 1 thiết bị.',
      inputSchema: {
        type: 'object',
        properties: {
          device_id: { type: 'string' },
          namespace: { type: 'string' },
          limit: { type: 'number', minimum: 1, maximum: 200 }
        },
        required: ['device_id']
      }
    }
  ]
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  if (name === 'memory_put') {
    const payload = putSchema.parse(args ?? {});
    const store = await readStore();
    const now = new Date().toISOString();
    const tags = [...new Set((payload.tags ?? []).map((t) => t.toLowerCase()))];

    const idx = store.items.findIndex((item) => isSameSlot(item, payload));

    if (idx >= 0) {
      store.items[idx] = {
        ...store.items[idx],
        value: payload.value,
        tags,
        updatedAt: now
      };
    } else {
      store.items.push({
        id: randomUUID(),
        device_id: payload.device_id,
        namespace: payload.namespace,
        key: payload.key,
        value: payload.value,
        tags,
        createdAt: now,
        updatedAt: now
      });
    }

    await writeStore(store);

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            { ok: true, device_id: payload.device_id, namespace: payload.namespace, key: payload.key },
            null,
            2
          )
        }
      ]
    };
  }

  if (name === 'memory_get') {
    const payload = getSchema.parse(args ?? {});
    const store = await readStore();
    const found = store.items.find((item) => isSameSlot(item, payload));

    return {
      content: [
        {
          type: 'text',
          text: found ? JSON.stringify(found, null, 2) : JSON.stringify({ ok: false, reason: 'not_found' }, null, 2)
        }
      ]
    };
  }

  if (name === 'memory_delete') {
    const payload = deleteSchema.parse(args ?? {});
    const store = await readStore();
    const nextItems = store.items.filter((item) => !isSameSlot(item, payload));
    const deleted = nextItems.length !== store.items.length;

    await writeStore({ items: nextItems });

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({ ok: true, deleted }, null, 2)
        }
      ]
    };
  }

  if (name === 'memory_search') {
    const payload = searchSchema.parse(args ?? {});
    const store = await readStore();

    const results = store.items
      .filter((item) => item.device_id === payload.device_id && item.namespace === payload.namespace)
      .map((item) => {
        const score = Math.max(
          rankText(item.key, payload.query),
          rankText(item.value, payload.query),
          rankText((item.tags || []).join(' '), payload.query)
        );

        return { item, score };
      })
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score || b.item.updatedAt.localeCompare(a.item.updatedAt))
      .slice(0, payload.limit)
      .map((entry) => ({ ...entry.item, score: entry.score }));

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({ ok: true, count: results.length, results }, null, 2)
        }
      ]
    };
  }

  if (name === 'memory_list_recent') {
    const payload = listSchema.parse(args ?? {});
    const store = await readStore();

    const results = store.items
      .filter((item) => item.device_id === payload.device_id && item.namespace === payload.namespace)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, payload.limit);

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({ ok: true, count: results.length, results }, null, 2)
        }
      ]
    };
  }

  throw new Error(`Unsupported tool: ${name}`);
});

const transport = new StdioServerTransport();
await server.connect(transport);
