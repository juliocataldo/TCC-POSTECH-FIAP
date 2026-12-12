// Rotas de campanhas. Leitura para os dois perfis; cadastro, edição, encerramento e exclusão só para
// o perfil de negócio (RBAC no servidor, guard global). Datas em ISO 8601; validação de tamanho e formato.
import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsISO8601, IsNumber, IsOptional, IsString, Length, Matches, Max, Min } from 'class-validator';
import { Papeis, ReqAutenticada } from './auth';
import { Campanhas, CANAIS, Canal, ETIQUETA } from './campanhas';

const JORNADA = /^[a-z0-9-]{3,60}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

class CampanhaDto {
  @IsString()
  @Length(3, 80, { message: 'O nome deve ter entre 3 e 80 caracteres.' })
  nome!: string;

  @Matches(ETIQUETA, { message: 'Etiqueta: campanha_ seguido de letras minúsculas, números ou _ (até 40).' })
  etiqueta!: string;

  @Matches(JORNADA)
  jornada!: string;

  @IsIn(CANAIS as unknown as string[], { message: 'Canal inválido.' })
  canal!: Canal;

  @IsISO8601({ strict: true }, { message: 'Início inválido.' })
  inicio!: string;

  @IsISO8601({ strict: true }, { message: 'Fim inválido.' })
  fim!: string;

  @IsOptional()
  @IsString()
  @Length(0, 200, { message: 'O objetivo tem no máximo 200 caracteres.' })
  objetivo?: string;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 }, { message: 'Meta inválida.' })
  @Min(0.001, { message: 'A meta precisa ser maior que zero.' })
  @Max(1, { message: 'A meta é uma fração de 0 a 1.' })
  meta_conversao?: number;
}

class ListaQuery {
  @IsOptional()
  @Matches(JORNADA)
  jornada?: string;
}

class CompararDto {
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(6)
  @Matches(UUID, { each: true })
  ids!: string[];
}

@Controller('api/campanhas')
export class CampanhasController {
  constructor(private readonly campanhas: Campanhas) {}

  @Get()
  listar(@Query() q: ListaQuery) {
    return { canais: CANAIS, campanhas: this.campanhas.listar(q.jornada) };
  }

  @Get(':id')
  visao(@Param('id', new ParseUUIDPipe({ version: '4' })) id: string) {
    return this.campanhas.visao(id);
  }

  @Post('comparacao')
  @HttpCode(200)
  comparar(@Body() dto: CompararDto) {
    return this.campanhas.comparar(dto.ids);
  }

  @Papeis('negocio')
  @Post()
  criar(@Body() dto: CampanhaDto) {
    return this.campanhas.criar(dto);
  }

  @Papeis('negocio')
  @Put(':id')
  editar(@Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @Body() dto: CampanhaDto) {
    return this.campanhas.editar(id, dto);
  }

  @Papeis('negocio')
  @Post(':id/encerramento')
  @HttpCode(200)
  encerrar(@Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @Req() req: ReqAutenticada) {
    return this.campanhas.encerrar(id, req.perfil!);
  }

  @Papeis('negocio')
  @Delete(':id')
  @HttpCode(204)
  apagar(@Param('id', new ParseUUIDPipe({ version: '4' })) id: string) {
    this.campanhas.apagar(id);
  }
}
