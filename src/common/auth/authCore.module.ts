import { Module } from '@nestjs/common'
import { JwtModule } from '@nestjs/jwt'
import { Configuration } from '../../config/configuration.js'
import { TokenService } from './token.service.js'

/**
 * The small part of sign in that every request needs: signing and checking access tokens. `CommonModule`
 * imports it for `AccessTokenGuard`, and `AuthModule` for the routes. The secret and the time rules are
 * passed to each call by `TokenService`, so the module itself holds only the key.
 */
@Module({
	imports: [
		JwtModule.registerAsync({
			inject: [Configuration],
			useFactory: (config: Configuration) => ({ secret: config.jwtAccessSecret }),
		}),
	],
	providers: [TokenService],
	exports: [TokenService],
})
export class AuthCoreModule {}
