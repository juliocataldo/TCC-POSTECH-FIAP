// Rotas do assistente. Somente leitura sobre os dados; sessão obrigatória (guard global).
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsBoolean, IsIn, IsOptional, IsString, Length, Matches } from 'class-validator';
import { ReqAutenticada } from '../auth';
import { PERIODOS } from '../catalogo';
import { Assistente } from './assistente.service';

const JORNADA = /^[a-z0-9-]{3,60}$/;

class PerguntaDto {
  @IsString()
  @Length(3, 300, { message: 'A pergunta deve ter entre 3 e 300 caracteres.' })
  pergunta!: string;

  @Matches(JORNADA)
  jornada!: string;

  @IsOptional()
  @IsIn(Object.keys(PERIODOS))
  periodo?: string;
}

class AvaliacaoDto {
  @IsBoolean()
  util!: boolean;
}

class EstadoQuery {
  @Matches(JORNADA)
  jornada!: string;
}

@Controller('api/assistente')
export class AssistenteController {
  constructor(private readonly assistente: Assistente) {}

  @Get()
  estado(@Query() q: EstadoQuery) {
    return this.assistente.estado(q.jornada);
  }

  // Cada pergunta pode custar tokens: limite bem menor que o do resto da API.
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('perguntas')
  @HttpCode(200)
  perguntar(@Body() dto: PerguntaDto, @Req() req: ReqAutenticada) {
    return this.assistente.perguntar(req.perfil!, dto.jornada, dto.pergunta, dto.periodo ?? '1h');
  }

  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('respostas/:id/avaliacao')
  @HttpCode(200)
  avaliar(@Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @Body() dto: AvaliacaoDto, @Req() req: ReqAutenticada) {
    return this.assistente.avaliar(req.perfil!, id, dto.util);
  }
}
