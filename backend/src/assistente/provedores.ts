// Provedores de LLM. Cada um guarda o histórico no formato nativo e expõe o mesmo contrato:
// pedir o próximo passo e devolver resultados de ferramentas. A escolha é por variável de ambiente.
import Anthropic from '@anthropic-ai/sdk';
import { Content, GoogleGenAI } from '@google/genai';

export interface Ferramenta {
  nome: string;
  descricao: string;
  esquema: Record<string, unknown>;
}

export interface Chamada {
  id: string;
  nome: string;
  args: Record<string, unknown>;
}

export interface Passo {
  texto: string;
  chamadas: Chamada[];
  fim: 'resposta' | 'ferramentas' | 'recusa' | 'limite';
  tokens?: { entrada: number; saida: number };
  modelo: string;
}

export interface ResultadoFerramenta {
  id: string;
  nome: string;
  conteudo: string;
  erro: boolean;
}

export interface Conversa {
  proximo(): Promise<Passo>;
  // aviso: instrução do orquestrador anexada aos resultados (por exemplo, fechar a resposta).
  responder(resultados: ResultadoFerramenta[], aviso?: string): void;
}

export interface Provedor {
  readonly nome: string;
  readonly modelo: string;
  iniciar(sistema: string, pergunta: string, ferramentas: Ferramenta[]): Conversa;
}

// ---------------- Claude (API da Anthropic) ----------------

// Modelos que aceitam fallback no servidor quando um classificador de segurança recusa a pergunta.
const COM_FALLBACK = new Set(['claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5', 'claude-fable-5-2', 'claude-fable-5-1']);

export class ProvedorClaude implements Provedor {
  readonly nome = 'anthropic';
  private readonly cliente: Anthropic;

  constructor(readonly modelo: string) {
    // A chave vem de ANTHROPIC_API_KEY (lida pelo SDK); nunca fica no código.
    this.cliente = new Anthropic({ timeout: 30_000, maxRetries: 1 });
  }

  iniciar(sistema: string, pergunta: string, ferramentas: Ferramenta[]): Conversa {
    const tools: Anthropic.Beta.BetaTool[] = ferramentas.map((f) => ({
      name: f.nome,
      description: f.descricao,
      input_schema: f.esquema as Anthropic.Beta.BetaTool.InputSchema,
    }));
    const mensagens: Anthropic.Beta.BetaMessageParam[] = [{ role: 'user', content: pergunta }];
    const cliente = this.cliente;
    const modelo = this.modelo;
    const fallback = COM_FALLBACK.has(modelo);

    return {
      async proximo(): Promise<Passo> {
        const r = await cliente.beta.messages.create({
          model: modelo,
          max_tokens: 4096,
          // Texto do sistema estável e cacheado; a pergunta vai na mensagem do usuário.
          system: [{ type: 'text', text: sistema, cache_control: { type: 'ephemeral' } }],
          tools,
          messages: mensagens,
          // Chat de negócio: respostas curtas, pouco raciocínio.
          output_config: { effort: 'low' },
          ...(fallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
        });
        mensagens.push({ role: 'assistant', content: r.content });
        const texto = r.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n').trim();
        const chamadas = r.content.flatMap((b) =>
          b.type === 'tool_use' ? [{ id: b.id, nome: b.name, args: (b.input ?? {}) as Record<string, unknown> }] : [],
        );
        const tokens = { entrada: r.usage.input_tokens + (r.usage.cache_read_input_tokens ?? 0), saida: r.usage.output_tokens };
        if (r.stop_reason === 'refusal') return { texto: '', chamadas: [], fim: 'recusa', tokens, modelo: r.model };
        if (r.stop_reason === 'max_tokens') return { texto, chamadas: [], fim: 'limite', tokens, modelo: r.model };
        return { texto, chamadas, fim: chamadas.length ? 'ferramentas' : 'resposta', tokens, modelo: r.model };
      },
      responder(resultados: ResultadoFerramenta[], aviso?: string) {
        // Todos os resultados voltam numa única mensagem, como a API espera; o aviso vai depois deles.
        const content: Anthropic.Beta.BetaContentBlockParam[] = resultados.map((x) => ({
          type: 'tool_result' as const, tool_use_id: x.id, content: x.conteudo, is_error: x.erro,
        }));
        if (aviso) content.push({ type: 'text', text: aviso });
        mensagens.push({ role: 'user', content });
      },
    };
  }
}

// ---------------- Modelo local (Ollama) ----------------

export class ProvedorOllama implements Provedor {
  readonly nome = 'ollama';

  constructor(readonly modelo: string, private readonly url: string) {}

  iniciar(sistema: string, pergunta: string, ferramentas: Ferramenta[]): Conversa {
    const tools = ferramentas.map((f) => ({ type: 'function', function: { name: f.nome, description: f.descricao, parameters: f.esquema } }));
    const mensagens: any[] = [
      { role: 'system', content: sistema },
      { role: 'user', content: pergunta },
    ];
    const { modelo, url } = this;
    let seq = 0;

    return {
      async proximo(): Promise<Passo> {
        const resp = await fetch(`${url}/api/chat`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: modelo, messages: mensagens, tools, stream: false, options: { temperature: 0.1, num_predict: 600 } }),
          signal: AbortSignal.timeout(90_000),
        });
        if (!resp.ok) throw new Error(`Ollama respondeu HTTP ${resp.status}`);
        const corpo: any = await resp.json();
        const msg = corpo.message ?? {};
        mensagens.push(msg);
        const chamadas: Chamada[] = (msg.tool_calls ?? []).map((c: any) => ({
          id: `ollama-${++seq}`,
          nome: String(c.function?.name ?? ''),
          args: typeof c.function?.arguments === 'string' ? JSON.parse(c.function.arguments) : (c.function?.arguments ?? {}),
        }));
        const tokens = { entrada: corpo.prompt_eval_count ?? 0, saida: corpo.eval_count ?? 0 };
        return { texto: String(msg.content ?? '').trim(), chamadas, fim: chamadas.length ? 'ferramentas' : 'resposta', tokens, modelo };
      },
      responder(resultados: ResultadoFerramenta[], aviso?: string) {
        for (const x of resultados) mensagens.push({ role: 'tool', tool_name: x.nome, content: x.conteudo });
        if (aviso) mensagens.push({ role: 'user', content: aviso });
      },
    };
  }
}

// ---------------- Gemini (API do Google) ----------------

export class ProvedorGemini implements Provedor {
  readonly nome = 'gemini';
  private readonly cliente: GoogleGenAI;

  constructor(readonly modelo: string) {
    // A chave vem de GEMINI_API_KEY no ambiente; nunca fica no código.
    this.cliente = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY, httpOptions: { timeout: 30_000 } });
  }

  iniciar(sistema: string, pergunta: string, ferramentas: Ferramenta[]): Conversa {
    const declaracoes = ferramentas.map((f) => ({ name: f.nome, description: f.descricao, parametersJsonSchema: f.esquema }));
    const historico: Content[] = [{ role: 'user', parts: [{ text: pergunta }] }];
    const { cliente, modelo } = this;
    let seq = 0;

    return {
      async proximo(): Promise<Passo> {
        const r = await cliente.models.generateContent({
          model: modelo,
          contents: historico,
          config: {
            systemInstruction: sistema,
            tools: [{ functionDeclarations: declaracoes }],
            maxOutputTokens: 2048,
            abortSignal: AbortSignal.timeout(45_000),
          },
        });
        const conteudo = r.candidates?.[0]?.content;
        // O conteúdo volta inteiro ao histórico (preserva as assinaturas de raciocínio do modelo).
        if (conteudo) historico.push({ role: 'model', parts: conteudo.parts ?? [] });
        const chamadas: Chamada[] = (r.functionCalls ?? []).map((c) => ({
          id: c.id ?? `gemini-${++seq}`,
          nome: c.name ?? '',
          args: (c.args ?? {}) as Record<string, unknown>,
        }));
        const texto = (conteudo?.parts ?? []).flatMap((p) => (p.text && !p.thought ? [p.text] : [])).join('').trim();
        const u = r.usageMetadata;
        const tokens = { entrada: u?.promptTokenCount ?? 0, saida: (u?.candidatesTokenCount ?? 0) + (u?.thoughtsTokenCount ?? 0) };
        const motivo = r.candidates?.[0]?.finishReason;
        if (r.promptFeedback?.blockReason || motivo === 'SAFETY' || motivo === 'PROHIBITED_CONTENT') {
          return { texto: '', chamadas: [], fim: 'recusa', tokens, modelo };
        }
        if (motivo === 'MAX_TOKENS' && !chamadas.length) return { texto, chamadas: [], fim: 'limite', tokens, modelo };
        return { texto, chamadas, fim: chamadas.length ? 'ferramentas' : 'resposta', tokens, modelo: r.modelVersion ?? modelo };
      },
      responder(resultados: ResultadoFerramenta[], aviso?: string) {
        historico.push({
          role: 'user',
          parts: [...resultados.map((x) => ({
            functionResponse: {
              id: x.id.startsWith('gemini-') ? undefined : x.id,
              name: x.nome,
              response: x.erro ? { error: x.conteudo } : { output: x.conteudo },
            },
          })), ...(aviso ? [{ text: aviso }] : [])],
        });
      },
    };
  }
}
