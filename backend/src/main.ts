import 'reflect-metadata';
import {
  ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger, Module, ValidationPipe,
} from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { join } from 'node:path';
import type { Response } from 'express';
import { config } from './config';
import { AutenticacaoGuard, OrigemGuard, SessaoController } from './auth';
import { Catalogo } from './catalogo';
import { Fontes } from './fontes';
import { Consultas } from './consultas';
import { Assistente } from './assistente/assistente.service';
import { AssistenteController } from './assistente/assistente.controller';
import { Chats } from './assistente/chats';
import { Campanhas } from './campanhas';
import { CampanhasController } from './campanhas.controller';
import { Torre } from './torre';
import { TorreController } from './torre.controller';
import { JornadasController } from './jornadas.controller';
import { CatalogoController } from './catalogo.controller';

// Erros: mensagem curta para o cliente, nunca stack trace.
@Catch()
class ErrosFilter implements ExceptionFilter {
  private readonly log = new Logger('Erros');
  catch(e: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    if (e instanceof HttpException) {
      const corpo = e.getResponse() as any;
      const msg = Array.isArray(corpo?.message) ? corpo.message.join('; ') : corpo?.message ?? e.message;
      res.status(e.getStatus()).json({ erro: String(msg).slice(0, 300) });
      return;
    }
    this.log.error(`Erro inesperado: ${(e as Error)?.name ?? 'desconhecido'}: ${String((e as Error)?.message).slice(0, 200)}`);
    res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ erro: 'Erro interno.' });
  }
}

@Module({
  imports: [ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 300 }])],
  controllers: [SessaoController, JornadasController, CatalogoController, AssistenteController, CampanhasController, TorreController],
  providers: [
    Fontes,
    Catalogo,
    Consultas,
    Assistente,
    Chats,
    Campanhas,
    Torre,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: OrigemGuard },
    { provide: APP_GUARD, useClass: AutenticacaoGuard },
  ],
})
class AppModule {}

async function iniciar() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn', 'log'] });
  app.disable('x-powered-by');
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          frameAncestors: ["'none'"],
          formAction: ["'self'"],
          // Em http://localhost não há TLS: forçar upgrade quebraria o laboratório.
          upgradeInsecureRequests: config.cookieSeguro ? [] : null,
        },
      },
      // HSTS só faz sentido servido por HTTPS (produção atrás de TLS).
      hsts: config.cookieSeguro,
    }),
  );
  app.use(cookieParser());
  app.useBodyParser('json', { limit: '16kb' });
  app.enableCors({ origin: [config.origemPermitida], credentials: true, methods: ['GET', 'POST', 'PUT', 'DELETE'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.useGlobalFilters(new ErrosFilter());
  app.useStaticAssets(join(__dirname, '..', 'public'), { index: 'index.html', dotfiles: 'deny' });
  await app.listen(config.porta, '0.0.0.0');
  new Logger('Inicio').log(`Backend ouvindo na porta ${config.porta}`);
}

iniciar();
