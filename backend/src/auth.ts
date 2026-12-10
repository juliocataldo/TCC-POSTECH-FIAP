import {
  Body, CanActivate, Controller, Delete, ExecutionContext, ForbiddenException, Get, HttpCode, Injectable,
  Post, Res, SetMetadata, UnauthorizedException, UseGuards, Req,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Throttle } from '@nestjs/throttler';
import { IsIn, IsString, Length } from 'class-validator';
import { createHash, timingSafeEqual } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import type { Request, Response } from 'express';
import { config, Perfil } from './config';

export const COOKIE = 'sessao';

// ---------- Rotas públicas e papéis ----------
export const PUBLICA = 'rota_publica';
export const Publica = () => SetMetadata(PUBLICA, true);
export const PAPEIS = 'papeis';
export const Papeis = (...p: Perfil[]) => SetMetadata(PAPEIS, p);

export interface ReqAutenticada extends Request {
  perfil?: Perfil;
}

function iguais(a: string, b: string): boolean {
  // Compara digests de tamanho fixo para não vazar tamanho nem conteúdo por tempo.
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

// AuthN + AuthZ em todas as rotas por padrão (guard global). Fail secure.
@Injectable()
export class AutenticacaoGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const alvo = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLICA, alvo)) return true;

    const req = ctx.switchToHttp().getRequest<ReqAutenticada>();
    const token = req.cookies?.[COOKIE];
    if (typeof token !== 'string' || token.length > 2048) throw new UnauthorizedException('Sessão necessária.');
    try {
      const { payload } = await jwtVerify(token, config.jwtSegredo, {
        algorithms: ['HS256'],
        issuer: config.jwtEmissor,
        audience: config.jwtAudiencia,
      });
      if (payload.sub !== 'negocio' && payload.sub !== 'tecnico') throw new Error('perfil inválido');
      req.perfil = payload.sub;
    } catch {
      throw new UnauthorizedException('Sessão inválida ou expirada.');
    }

    const papeis = this.reflector.getAllAndOverride<Perfil[]>(PAPEIS, alvo);
    if (papeis && !papeis.includes(req.perfil!)) throw new ForbiddenException('Seu perfil não tem acesso a esta ação.');
    return true;
  }
}

// Defesa extra contra CSRF além do SameSite=Strict: requisições que alteram estado
// precisam vir da origem do próprio front.
@Injectable()
export class OrigemGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<Request>();
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return true;
    const origem = req.headers.origin;
    if (origem !== config.origemPermitida) throw new ForbiddenException('Origem não permitida.');
    return true;
  }
}

class LoginDto {
  @IsIn(['negocio', 'tecnico'])
  perfil!: Perfil;

  @IsString()
  @Length(16, 256)
  chave!: string;
}

@Controller('api/sessao')
export class SessaoController {
  @Publica()
  @Post()
  @HttpCode(204)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async entrar(@Body() dto: LoginDto, @Res({ passthrough: true }) res: Response): Promise<void> {
    if (!iguais(dto.chave, config.chaves[dto.perfil])) {
      throw new UnauthorizedException('Perfil ou chave inválidos.');
    }
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(dto.perfil)
      .setIssuer(config.jwtEmissor)
      .setAudience(config.jwtAudiencia)
      .setIssuedAt()
      .setExpirationTime(`${config.jwtValidadeSegundos}s`)
      .sign(config.jwtSegredo);
    res.cookie(COOKIE, token, {
      httpOnly: true,
      sameSite: 'strict',
      secure: config.cookieSeguro,
      path: '/api',
      maxAge: config.jwtValidadeSegundos * 1000,
    });
  }

  @Publica()
  @Delete()
  @HttpCode(204)
  sair(@Res({ passthrough: true }) res: Response): void {
    res.clearCookie(COOKIE, { path: '/api', httpOnly: true, sameSite: 'strict', secure: config.cookieSeguro });
  }

  @Get()
  eu(@Req() req: ReqAutenticada) {
    return { perfil: req.perfil };
  }
}

export { UseGuards };
