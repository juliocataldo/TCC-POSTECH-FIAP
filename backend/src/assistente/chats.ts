// Histórico de conversas do assistente, separado por perfil. Guarda só perguntas (com dados pessoais
// mascarados) e respostas agregadas. Fica no volume de dados e pode ser apagado pela própria pessoa.
import { Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { config, Perfil } from '../config';
import type { Resposta } from './assistente.service';

export interface Mensagem {
  pergunta: string;
  resposta: Resposta;
  em: string;
}

export interface Conversa {
  id: string;
  titulo: string;
  criada_em: string;
  atualizada_em: string;
  mensagens: Mensagem[];
}

const MAX_CONVERSAS = 50;
const MAX_MENSAGENS = 30;

// Mascara padrões de dado pessoal antes de guardar ou enviar a pergunta ao modelo.
export function mascararPii(texto: string): string {
  return texto
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[e-mail removido]')
    .replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, '[CPF removido]')
    .replace(/\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g, '[CNPJ removido]')
    .replace(/(\+?55\s?)?\(?\d{2}\)?\s?9?\d{4}[-\s]?\d{4}\b/g, '[telefone removido]')
    .replace(/\b\d{9,}\b/g, '[número removido]');
}

@Injectable()
export class Chats implements OnModuleInit {
  private dados: Record<Perfil, Conversa[]> = { negocio: [], tecnico: [] };
  private readonly arquivo = join(config.dadosDir, 'chats.json');

  onModuleInit() {
    if (existsSync(this.arquivo)) this.dados = { negocio: [], tecnico: [], ...JSON.parse(readFileSync(this.arquivo, 'utf8')) };
  }

  listar(perfil: Perfil) {
    return this.dados[perfil].map((c) => ({ id: c.id, titulo: c.titulo, atualizada_em: c.atualizada_em, mensagens: c.mensagens.length }));
  }

  obter(perfil: Perfil, id: string): Conversa {
    const c = this.dados[perfil].find((x) => x.id === id);
    if (!c) throw new NotFoundException('Conversa não encontrada.');
    return c;
  }

  // Últimas trocas da conversa, para o modelo entender perguntas de continuação ("e no Android?").
  contexto(perfil: Perfil, id: string | undefined, quantas = 3) {
    if (!id) return [];
    const c = this.dados[perfil].find((x) => x.id === id);
    return (c?.mensagens ?? []).slice(-quantas).map((m) => ({ pergunta: m.pergunta, resposta: m.resposta.texto }));
  }

  anexar(perfil: Perfil, id: string | undefined, pergunta: string, resposta: Resposta): string {
    const agora = new Date().toISOString();
    let c = id ? this.dados[perfil].find((x) => x.id === id) : undefined;
    if (!c) {
      c = { id: randomUUID(), titulo: pergunta.slice(0, 80), criada_em: agora, atualizada_em: agora, mensagens: [] };
      this.dados[perfil].unshift(c);
      this.dados[perfil] = this.dados[perfil].slice(0, MAX_CONVERSAS);
    }
    c.mensagens.push({ pergunta, resposta, em: agora });
    c.mensagens = c.mensagens.slice(-MAX_MENSAGENS);
    c.atualizada_em = agora;
    // A conversa mais recente sobe para o topo da lista.
    this.dados[perfil] = [c, ...this.dados[perfil].filter((x) => x !== c)];
    this.salvar();
    return c.id;
  }

  apagar(perfil: Perfil, id: string) {
    const antes = this.dados[perfil].length;
    this.dados[perfil] = this.dados[perfil].filter((x) => x.id !== id);
    if (this.dados[perfil].length === antes) throw new NotFoundException('Conversa não encontrada.');
    this.salvar();
  }

  apagarTudo(perfil: Perfil) {
    this.dados[perfil] = [];
    this.salvar();
  }

  private salvar() {
    const tmp = `${this.arquivo}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.dados), { mode: 0o600 });
    renameSync(tmp, this.arquivo);
  }
}
