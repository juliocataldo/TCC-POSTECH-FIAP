// Escrita: preferências (qualquer perfil, sobre o próprio perfil) e cadastro de indicadores (só técnico).
import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Req } from '@nestjs/common';
import { ArrayMaxSize, IsArray, IsIn, IsString, Length, Matches } from 'class-validator';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Papeis, ReqAutenticada } from './auth';
import { Catalogo, Formato } from './catalogo';
import { config } from './config';
import { Fontes } from './fontes';

const SLUG = /^[a-z][a-z0-9_]{2,39}$/;

class PreferenciasDto {
  @IsArray()
  @ArrayMaxSize(20)
  @Matches(SLUG, { each: true })
  indicadores!: string[];
}

class TesteDto {
  @IsString()
  @Length(10, 1000)
  consulta!: string;
}

class NovoIndicadorDto extends TesteDto {
  @Matches(SLUG, { message: 'Identificador: letras minúsculas, números e _ (3 a 40).' })
  id!: string;

  @IsString()
  @Length(3, 80)
  nome!: string;

  @IsString()
  @Length(5, 200)
  pergunta!: string;

  @IsIn(['numero', 'percentual', 'segundos'])
  formato!: Formato;

  @IsIn(['maior', 'menor'])
  bom_quando!: 'maior' | 'menor';
}

@Controller('api')
export class CatalogoController {
  private readonly arquivoPref = join(config.dadosDir, 'preferencias.json');

  constructor(private readonly catalogo: Catalogo, private readonly fontes: Fontes) {}

  private lerPref(): Record<string, Record<string, string[]>> {
    return existsSync(this.arquivoPref) ? JSON.parse(readFileSync(this.arquivoPref, 'utf8')) : {};
  }

  @Get('preferencias/:jornada')
  preferencias(@Param('jornada') jid: string, @Req() req: ReqAutenticada) {
    const j = this.catalogo.jornada(jid);
    const salvas = this.lerPref()[req.perfil!]?.[j.id];
    const validas = new Set(this.catalogo.indicadores(j).map((i) => i.id));
    const ids = salvas?.filter((i) => validas.has(i)) ?? this.catalogo.indicadores(j).filter((i) => i.padrao).map((i) => i.id);
    return { indicadores: ids };
  }

  @Put('preferencias/:jornada')
  salvarPreferencias(@Param('jornada') jid: string, @Body() dto: PreferenciasDto, @Req() req: ReqAutenticada) {
    const j = this.catalogo.jornada(jid);
    const validas = new Set(this.catalogo.indicadores(j).map((i) => i.id));
    const invalidos = dto.indicadores.filter((i) => !validas.has(i));
    if (invalidos.length) throw new BadRequestException('Indicador desconhecido na seleção.');
    const todas = this.lerPref();
    todas[req.perfil!] = { ...(todas[req.perfil!] ?? {}), [j.id]: [...new Set(dto.indicadores)] };
    const tmp = `${this.arquivoPref}.tmp`;
    writeFileSync(tmp, JSON.stringify(todas, null, 2));
    renameSync(tmp, this.arquivoPref);
    return { indicadores: todas[req.perfil!][j.id] };
  }

  @Papeis('tecnico')
  @Get('catalogo/metricas')
  async metricas() {
    const nomes = (await this.fontes.promNomesMetricas()).filter((n) => n.startsWith('app_'));
    return { metricas: nomes, placeholders: ['{{filtros}}', '{{periodo}}'] };
  }

  @Papeis('tecnico')
  @Post('catalogo/jornadas/:jornada/indicadores/teste')
  @HttpCode(200)
  async testar(@Param('jornada') jid: string, @Body() dto: TesteDto) {
    const j = this.catalogo.jornada(jid);
    return { valor_ultima_hora: await this.catalogo.validarConsultaTecnica(j, dto.consulta) };
  }

  @Papeis('tecnico')
  @Post('catalogo/jornadas/:jornada/indicadores')
  async cadastrar(@Param('jornada') jid: string, @Body() dto: NovoIndicadorDto) {
    const j = this.catalogo.jornada(jid);
    return this.catalogo.cadastrar(j, { ...dto });
  }

  @Papeis('tecnico')
  @Delete('catalogo/jornadas/:jornada/indicadores/:id')
  @HttpCode(204)
  remover(@Param('jornada') jid: string, @Param('id') id: string) {
    this.catalogo.remover(this.catalogo.jornada(jid), id);
  }
}
