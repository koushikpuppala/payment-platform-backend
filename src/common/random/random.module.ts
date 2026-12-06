import { Global, Module } from '@nestjs/common'
import { Random } from './random.js'

/** Makes `Random` available everywhere, so a test can replace the one provider. */
@Global()
@Module({ providers: [Random], exports: [Random] })
export class RandomModule {}
