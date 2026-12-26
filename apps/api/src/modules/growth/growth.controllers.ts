import { BadRequestException, Body, Controller, Get, HttpCode, Param, Post, Req, UseGuards } from '@nestjs/common';
import { ActivationNudgeKey, Role } from '@prisma/client';
import { AuthenticatedRequest, JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { ActivationNudgesService } from './activation-nudges.service';
import { TipsOptOutDto } from './growth.dto';

/** Admin Growth page: activation funnel, nudge results, email previews and a manual send. */
@Controller('admin/growth')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.PLATFORM_ADMIN)
export class GrowthAdminController {
  constructor(private readonly nudges: ActivationNudgesService) {}

  @Get('activation')
  report() {
    return this.nudges.report();
  }

  @Get('activation/preview/:key')
  preview(@Param('key') key: string, @Req() req: AuthenticatedRequest) {
    if (!(Object.values(ActivationNudgeKey) as string[]).includes(key)) throw new BadRequestException('Unknown nudge.');
    return this.nudges.preview(key as ActivationNudgeKey, req.user.sub);
  }

  /** Sends the nudges due right now (same rules and per-run cap as the daily job). */
  @Post('activation/send')
  @HttpCode(200)
  send() {
    return this.nudges.run();
  }
}

/** The signed-out "Stop these tips" link in activation nudge emails. */
@Controller('growth')
export class GrowthPublicController {
  constructor(private readonly nudges: ActivationNudgesService) {}

  @Post('tips-unsubscribe')
  @HttpCode(200)
  unsubscribe(@Body() dto: TipsOptOutDto) {
    return this.nudges.setOptOut(dto.u, dto.t, dto.stop !== false);
  }
}
