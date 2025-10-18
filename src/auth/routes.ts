import { Hono } from 'hono';
import { GoogleOAuthService } from './google';
import { HubSpotOAuthService } from './hubspot';
import { JWTService } from './jwt';
import { EncryptionService } from './encryption';
import { DatabaseService } from '../database/supabase';
import type { Env } from '../types';

const auth = new Hono();

// Helper function to safely get environment variables
function getEnv(c: any): Env {
  return c.env as Env;
}

// Google OAuth endpoints
auth.get('/google', async (c) => {
  try {
    const env = getEnv(c);
    
    const googleOAuth = new GoogleOAuthService({
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
      redirectUri: env.GOOGLE_REDIRECT_URI || `${new URL(c.req.url).origin}/auth/google/callback`,
      scopes: env.GOOGLE_SCOPES && typeof env.GOOGLE_SCOPES === 'string' ? env.GOOGLE_SCOPES.split(' ') : undefined,
    });

    const { authUrl, state } = googleOAuth.generateAuthUrl();

    // Store state in a temporary cache (in production, use KV or session storage)
    if (env.TOKEN_CACHE) {
      await env.TOKEN_CACHE.put(`oauth_state:${state}`, 'google', { expirationTtl: 600 });
    }

    return c.json({ authUrl, state });
  } catch (error) {
    return c.json({ 
      error: { 
        code: 'OAUTH_ERROR', 
        message: 'Failed to initiate Google OAuth' 
      } 
    }, 500);
  }
});

// GET callback for Google OAuth (when Google redirects directly to backend)
auth.get('/google/callback', async (c) => {
  try {
    const code = c.req.query('code');
    const state = c.req.query('state');
    const error = c.req.query('error');

    if (error) {
      return c.json({ 
        error: { 
          code: 'OAUTH_ERROR', 
          message: `OAuth error: ${error}` 
        } 
      }, 400);
    }

    if (!code || !state) {
      return c.json({ 
        error: { 
          code: 'INVALID_REQUEST', 
          message: 'Missing code or state parameter' 
        } 
      }, 400);
    }

    const env = getEnv(c);

    // Verify state (in production, verify against stored state)
    if (env.TOKEN_CACHE) {
      const storedProvider = await env.TOKEN_CACHE.get(`oauth_state:${state}`);
      if (storedProvider !== 'google') {
        console.log('State verification failed:', { state, storedProvider });
        return c.json({ 
          error: { 
            code: 'INVALID_STATE', 
            message: 'Invalid state parameter' 
          } 
        }, 400);
      }
      await env.TOKEN_CACHE.delete(`oauth_state:${state}`);
    } else {
      // In development without KV cache, just log the state for debugging
      console.log('Development mode: Skipping state verification for state:', state);
    }

    const googleOAuth = new GoogleOAuthService({
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
      redirectUri: env.GOOGLE_REDIRECT_URI || `${new URL(c.req.url).origin}/auth/google/callback`,
    });

    // Exchange code for tokens
    const tokens = await googleOAuth.exchangeCodeForTokens(code);
    const userInfo = await googleOAuth.getUserInfo(tokens.access_token);

    // Initialize services
    const db = new DatabaseService(env);
    const encryption = new EncryptionService(env.ENCRYPTION_KEY);
    const jwtService = new JWTService(env.JWT_SECRET, env.JWT_REFRESH_SECRET || env.JWT_SECRET);

    // Check if user exists, create if not
    let user = await db.getUserByEmail(userInfo.email);
    if (!user) {
      user = await db.createUser({
        email: userInfo.email,
        name: userInfo.name,
        picture: userInfo.picture,
        google_connected: true,
        hubspot_connected: false,
        preferences: {},
      });
    } else {
      // Update user info and connection status
      user = await db.updateUser(user.id, {
        name: userInfo.name,
        picture: userInfo.picture,
        google_connected: true,
        last_login: new Date().toISOString(),
      });
    }

    // Store encrypted OAuth credentials
    await db.storeOAuthCredentials({
      user_id: user.id,
      provider: 'google',
      access_token: await encryption.encrypt(tokens.access_token),
      refresh_token: await encryption.encrypt(tokens.refresh_token || ''),
      token_expiry: new Date(Date.now() + tokens.expires_in * 1000).toISOString(),
      scopes: ['email', 'profile', 'gmail.readonly', 'calendar.readonly'],
      provider_data: await encryption.encryptObject({
        google_id: userInfo.id,
        verified_email: userInfo.verified_email,
      }),
    });

    // Generate JWT tokens
    const jwtTokens = await jwtService.generateTokens(user.id, user.email);

    // For GET callback, redirect to frontend with tokens or success page
    const frontendUrl = getEnv(c).FRONTEND_URL || 'http://localhost:5173';
    const redirectUrl = `${frontendUrl}/auth/success?token=${jwtTokens.accessToken}&refresh=${jwtTokens.refreshToken}`;
    
    return c.redirect(redirectUrl);
  } catch (error) {
    console.error('Google OAuth callback error:', error);
    const frontendUrl = getEnv(c).FRONTEND_URL || 'http://localhost:5173';
    const errorUrl = `${frontendUrl}/auth/error?message=${encodeURIComponent('Authentication failed')}`;
    return c.redirect(errorUrl);
  }
});

auth.post('/google/callback', async (c) => {
  try {
    const { code, state } = await c.req.json();

    if (!code || !state) {
      return c.json({ 
        error: { 
          code: 'INVALID_REQUEST', 
          message: 'Missing code or state parameter' 
        } 
      }, 400);
    }

    const env = getEnv(c);

    // Verify state (in production, verify against stored state)
    if (env.TOKEN_CACHE) {
      const storedProvider = await env.TOKEN_CACHE.get(`oauth_state:${state}`);
      if (storedProvider !== 'google') {
        console.log('State verification failed:', { state, storedProvider });
        return c.json({ 
          error: { 
            code: 'INVALID_STATE', 
            message: 'Invalid state parameter' 
          } 
        }, 400);
      }
      await env.TOKEN_CACHE.delete(`oauth_state:${state}`);
    } else {
      // In development without KV cache, just log the state for debugging
      console.log('Development mode: Skipping state verification for state:', state);
    }

    const googleOAuth = new GoogleOAuthService({
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
      redirectUri: env.GOOGLE_REDIRECT_URI || `${new URL(c.req.url).origin}/auth/google/callback`,
    });

    // Exchange code for tokens
    const tokens = await googleOAuth.exchangeCodeForTokens(code);
    const userInfo = await googleOAuth.getUserInfo(tokens.access_token);

    // Initialize services
    const db = new DatabaseService(env);
    const encryption = new EncryptionService(env.ENCRYPTION_KEY);
    const jwtService = new JWTService(env.JWT_SECRET, env.JWT_REFRESH_SECRET || env.JWT_SECRET);

    // Check if user exists, create if not
    let user = await db.getUserByEmail(userInfo.email);
    if (!user) {
      user = await db.createUser({
        email: userInfo.email,
        name: userInfo.name,
        picture: userInfo.picture,
        google_connected: true,
        hubspot_connected: false,
        preferences: {},
      });
    } else {
      // Update user info and connection status
      user = await db.updateUser(user.id, {
        name: userInfo.name,
        picture: userInfo.picture,
        google_connected: true,
        last_login: new Date().toISOString(),
      });
    }

    // Store encrypted OAuth credentials
    await db.storeOAuthCredentials({
      user_id: user.id,
      provider: 'google',
      access_token: await encryption.encrypt(tokens.access_token),
      refresh_token: await encryption.encrypt(tokens.refresh_token || ''),
      token_expiry: new Date(Date.now() + tokens.expires_in * 1000).toISOString(),
      scopes: ['email', 'profile', 'gmail.readonly', 'calendar.readonly'],
      provider_data: await encryption.encryptObject({
        google_id: userInfo.id,
        verified_email: userInfo.verified_email,
      }),
    });

    // Generate JWT tokens
    const jwtTokens = await jwtService.generateTokens(user.id, user.email);

    return c.json({
      success: true,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        picture: user.picture,
        googleConnected: true,
        hubspotConnected: user.hubspot_connected,
      },
      tokens: jwtTokens,
    });

  } catch (error) {
    console.error('Google OAuth callback error:', error);
    return c.json({ 
      error: { 
        code: 'OAUTH_ERROR', 
        message: 'Failed to complete Google OAuth' 
      } 
    }, 500);
  }
});

// HubSpot OAuth endpoints
auth.get('/hubspot', async (c) => {
  try {
    const env = getEnv(c);
    
    const hubspotOAuth = new HubSpotOAuthService({
      clientId: env.HUBSPOT_CLIENT_ID,
      clientSecret: env.HUBSPOT_CLIENT_SECRET,
      redirectUri: env.HUBSPOT_REDIRECT_URI || `${new URL(c.req.url).origin}/auth/hubspot/callback`,
    });

    const { authUrl, state } = hubspotOAuth.generateAuthUrl();

    // Store state
    if (env.TOKEN_CACHE) {
      await env.TOKEN_CACHE.put(`oauth_state:${state}`, 'hubspot', { expirationTtl: 600 });
    }

    return c.json({ authUrl, state });
  } catch (error) {
    return c.json({ 
      error: { 
        code: 'OAUTH_ERROR', 
        message: 'Failed to initiate HubSpot OAuth' 
      } 
    }, 500);
  }
});

// GET callback for HubSpot OAuth (when HubSpot redirects directly to backend)
auth.get('/hubspot/callback', async (c) => {
  try {
    const code = c.req.query('code');
    const state = c.req.query('state');
    const error = c.req.query('error');

    if (error) {
      return c.json({ 
        error: { 
          code: 'OAUTH_ERROR', 
          message: `OAuth error: ${error}` 
        } 
      }, 400);
    }

    if (!code || !state) {
      return c.json({ 
        error: { 
          code: 'INVALID_REQUEST', 
          message: 'Missing code or state parameter' 
        } 
      }, 400);
    }

    const env = getEnv(c);

    // Verify state
    if (env.TOKEN_CACHE) {
      const storedProvider = await env.TOKEN_CACHE.get(`oauth_state:${state}`);
      if (storedProvider !== 'hubspot') {
        console.log('HubSpot state verification failed:', { state, storedProvider });
        return c.json({ 
          error: { 
            code: 'INVALID_STATE', 
            message: 'Invalid state parameter' 
          } 
        }, 400);
      }
      await env.TOKEN_CACHE.delete(`oauth_state:${state}`);
    } else {
      // In development without KV cache, just log the state for debugging
      console.log('Development mode: Skipping HubSpot state verification for state:', state);
    }

    // For HubSpot, we need an existing authenticated user
    const authHeader = c.req.header('Authorization');
    if (!authHeader?.startsWith('Bearer ')) {
      // If no auth header, redirect to frontend with error
      const frontendUrl = getEnv(c).FRONTEND_URL || 'http://localhost:5173';
      const errorUrl = `${frontendUrl}/auth/error?message=${encodeURIComponent('Please login with Google first')}`;
      return c.redirect(errorUrl);
    }

    // Get user from JWT token 
    const token = authHeader.substring(7);
    const jwtService = new JWTService(env.JWT_SECRET, env.JWT_REFRESH_SECRET || env.JWT_SECRET);
    const payload = await jwtService.verifyAccessToken(token);
    
    const db = new DatabaseService(env);
    const user = await db.getUserById(payload.sub);
    
    if (!user) {
      const frontendUrl = getEnv(c).FRONTEND_URL || 'http://localhost:5173';
      const errorUrl = `${frontendUrl}/auth/error?message=${encodeURIComponent('User not found')}`;
      return c.redirect(errorUrl);
    }

    const hubspotOAuth = new HubSpotOAuthService({
      clientId: env.HUBSPOT_CLIENT_ID,
      clientSecret: env.HUBSPOT_CLIENT_SECRET,
      redirectUri: env.HUBSPOT_REDIRECT_URI || `${new URL(c.req.url).origin}/auth/hubspot/callback`,
    });

    // Exchange code for tokens
    const tokens = await hubspotOAuth.exchangeCodeForTokens(code);
    const tokenInfo = await hubspotOAuth.getTokenInfo(tokens.access_token);

    // Initialize services
    const encryption = new EncryptionService(env.ENCRYPTION_KEY);

    // Update user's HubSpot connection status
    await db.updateUser(user.id, {
      hubspot_connected: true,
      last_login: new Date().toISOString(),
    });

    // Store encrypted OAuth credentials
    await db.storeOAuthCredentials({
      user_id: user.id,
      provider: 'hubspot',
      access_token: await encryption.encrypt(tokens.access_token),
      refresh_token: await encryption.encrypt(tokens.refresh_token || ''),
      token_expiry: new Date(Date.now() + tokens.expires_in * 1000).toISOString(),
      scopes: ['crm.objects.contacts.read', 'crm.objects.companies.read', 'crm.objects.deals.read'],
      provider_data: await encryption.encryptObject({
        hubspot_user_id: tokenInfo.userId,
        hub_domain: tokenInfo.hubDomain,
        portal_id: tokenInfo.portalId,
        app_id: tokenInfo.appId,
      }),
    });

    // Redirect to frontend with success flag
    const frontendUrl = getEnv(c).FRONTEND_URL || 'http://localhost:5173';
    const successUrl = `${frontendUrl}/dashboard?hubspot_connected=true`;
    
    return c.redirect(successUrl);
  } catch (error) {
    console.error('HubSpot OAuth callback error:', error);
    const frontendUrl = getEnv(c).FRONTEND_URL || 'http://localhost:5173';
    const errorUrl = `${frontendUrl}/auth/error?message=${encodeURIComponent('HubSpot connection failed')}`;
    return c.redirect(errorUrl);
  }
});

auth.post('/hubspot/callback', async (c) => {
  try {
    const { code, state } = await c.req.json();

    if (!code || !state) {
      return c.json({ 
        error: { 
          code: 'INVALID_REQUEST', 
          message: 'Missing code or state parameter' 
        } 
      }, 400);
    }

    const env = getEnv(c);

    // Verify state
    if (env.TOKEN_CACHE) {
      const storedProvider = await env.TOKEN_CACHE.get(`oauth_state:${state}`);
      if (storedProvider !== 'hubspot') {
        console.log('HubSpot POST state verification failed:', { state, storedProvider });
        return c.json({ 
          error: { 
            code: 'INVALID_STATE', 
            message: 'Invalid state parameter' 
          } 
        }, 400);
      }
      await env.TOKEN_CACHE.delete(`oauth_state:${state}`);
    } else {
      // In development without KV cache, just log the state for debugging
      console.log('Development mode: Skipping HubSpot POST state verification for state:', state);
    }

    // Get user from JWT token (HubSpot connection requires existing authentication)
    const authHeader = c.req.header('Authorization');
    if (!authHeader?.startsWith('Bearer ')) {
      return c.json({ 
        error: { 
          code: 'UNAUTHORIZED', 
          message: 'Authentication required for HubSpot connection' 
        } 
      }, 401);
    }

    const token = authHeader.substring(7);
    const jwtService = new JWTService(env.JWT_SECRET, env.JWT_REFRESH_SECRET || env.JWT_SECRET);
    const payload = await jwtService.verifyAccessToken(token);

    const hubspotOAuth = new HubSpotOAuthService({
      clientId: env.HUBSPOT_CLIENT_ID,
      clientSecret: env.HUBSPOT_CLIENT_SECRET,
      redirectUri: env.HUBSPOT_REDIRECT_URI || `${new URL(c.req.url).origin}/auth/hubspot/callback`,
    });

    // Exchange code for tokens
    const tokens = await hubspotOAuth.exchangeCodeForTokens(code);
    const tokenInfo = await hubspotOAuth.getTokenInfo(tokens.access_token);

    // Log token info for debugging
    console.log('HubSpot tokenInfo received:', JSON.stringify(tokenInfo, null, 2));

    // Validate required token info
    if (!tokenInfo) {
      throw new Error('Failed to get token info from HubSpot');
    }

    // Initialize services
    const db = new DatabaseService(env);
    const encryption = new EncryptionService(env.ENCRYPTION_KEY);

    // Update user HubSpot connection status
    await db.updateUser(payload.sub, {
      hubspot_connected: true,
    });

    // Store encrypted HubSpot credentials
    await db.storeOAuthCredentials({
      user_id: payload.sub,
      provider: 'hubspot',
      access_token: await encryption.encrypt(tokens.access_token),
      refresh_token: await encryption.encrypt(tokens.refresh_token),
      token_expiry: new Date(Date.now() + tokens.expires_in * 1000).toISOString(),
      scopes: tokenInfo.scopes || [],
      provider_data: await encryption.encryptObject({
        portal_id: tokenInfo.portalId || null,
        app_id: tokenInfo.appId || null,
        user_id: tokenInfo.userId || null,
        hub_domain: tokenInfo.hubDomain || null,
      }),
    });

    return c.json({
      success: true,
      hubspotConnected: true,
      portalId: tokenInfo.portalId ? tokenInfo.portalId.toString() : null,
    });

  } catch (error) {
    console.error('HubSpot OAuth callback error:', error);
    return c.json({ 
      error: { 
        code: 'OAUTH_ERROR', 
        message: 'Failed to complete HubSpot OAuth' 
      } 
    }, 500);
  }
});

// Token refresh endpoint
auth.post('/refresh', async (c) => {
  try {
    const { refreshToken } = await c.req.json();

    if (!refreshToken) {
      return c.json({ 
        error: { 
          code: 'INVALID_REQUEST', 
          message: 'Refresh token is required' 
        } 
      }, 400);
    }

    const env = getEnv(c);
    const jwtService = new JWTService(env.JWT_SECRET, env.JWT_REFRESH_SECRET || env.JWT_SECRET);
    const payload = await jwtService.verifyRefreshToken(refreshToken);

    // Generate new access token
    const newTokens = await jwtService.generateTokens(payload.sub, payload.email);

    return c.json({
      accessToken: newTokens.accessToken,
      expiresIn: newTokens.expiresIn,
    });

  } catch (error) {
    return c.json({ 
      error: { 
        code: 'INVALID_TOKEN', 
        message: 'Invalid or expired refresh token' 
      } 
    }, 401);
  }
});

// Logout endpoint
auth.post('/logout', async (c) => {
  try {
    // In a more complex setup, you might want to blacklist the token
    // For now, we'll just return success as the client will discard the token
    return c.json({
      success: true,
      message: 'Logged out successfully',
    });
  } catch (error) {
    return c.json({ 
      error: { 
        code: 'LOGOUT_ERROR', 
        message: 'Failed to logout' 
      } 
    }, 500);
  }
})

// HubSpot OAuth disconnect
.post('/hubspot/disconnect', async (c) => {
  try {
    const authHeader = c.req.header('Authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return c.json({ success: false, message: 'Authentication required' }, 401);
    }

    const token = authHeader.substring(7);
    const env = getEnv(c);
    const jwtService = new JWTService(env.JWT_SECRET, env.JWT_REFRESH_SECRET || env.JWT_SECRET);
    const decoded = await jwtService.verifyAccessToken(token);
    
    if (!decoded || !decoded.sub) {
      return c.json({ success: false, message: 'Invalid token' }, 401);
    }

    // Initialize database service
    const db = new DatabaseService(env);

    // Remove HubSpot connection from database
    await db.updateUser(decoded.sub, {
      hubspot_connected: false
    });

    // Also remove OAuth credentials
    // Note: This would require a method to delete OAuth credentials by user_id and provider
    // For now, we'll just update the connection status

    return c.json({ 
      success: true, 
      message: 'HubSpot disconnected successfully' 
    });

  } catch (error) {
    console.error('HubSpot disconnect error:', error);
    return c.json({ success: false, message: 'Internal server error' }, 500);
  }
});

export default auth;
