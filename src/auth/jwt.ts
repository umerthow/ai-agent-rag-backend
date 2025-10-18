// JWT token management
export interface TokenPayload {
  sub: string; // user ID
  email: string;
  iat: number;
  exp: number;
  type?: 'refresh';
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

export class JWTService {
  private secret: string;
  private refreshSecret: string;

  constructor(secret: string, refreshSecret: string) {
    this.secret = secret;
    this.refreshSecret = refreshSecret;
  }

  async generateTokens(userId: string, email: string): Promise<TokenPair> {
    const now = Math.floor(Date.now() / 1000);
    const accessTokenExpiry = now + 3600; // 1 hour
    const refreshTokenExpiry = now + (7 * 24 * 3600); // 7 days

    const accessPayload: TokenPayload = {
      sub: userId,
      email,
      iat: now,
      exp: accessTokenExpiry,
    };

    const refreshPayload: TokenPayload = {
      sub: userId,
      email,
      iat: now,
      exp: refreshTokenExpiry,
      type: 'refresh',
    };

    const accessToken = await this.signToken(accessPayload, this.secret);
    const refreshToken = await this.signToken(refreshPayload, this.refreshSecret);

    return {
      accessToken,
      refreshToken,
      expiresIn: 3600,
    };
  }

  async verifyAccessToken(token: string): Promise<TokenPayload> {
    return this.verifyToken(token, this.secret);
  }

  async verifyRefreshToken(token: string): Promise<TokenPayload> {
    const payload = await this.verifyToken(token, this.refreshSecret);
    if (payload.type !== 'refresh') {
      throw new Error('Invalid refresh token');
    }
    return payload;
  }

  private async signToken(payload: TokenPayload, secret: string): Promise<string> {
    // Simple JWT implementation for Cloudflare Workers
    const header = {
      alg: 'HS256',
      typ: 'JWT',
    };

    const encodedHeader = this.base64URLEncode(JSON.stringify(header));
    const encodedPayload = this.base64URLEncode(JSON.stringify(payload));
    const signature = await this.sign(`${encodedHeader}.${encodedPayload}`, secret);

    return `${encodedHeader}.${encodedPayload}.${signature}`;
  }

  private async verifyToken(token: string, secret: string): Promise<TokenPayload> {
    const parts = token.split('.');
    if (parts.length !== 3) {
      throw new Error('Invalid token format');
    }

    const [encodedHeader, encodedPayload, signature] = parts;
    const expectedSignature = await this.sign(`${encodedHeader}.${encodedPayload}`, secret);

    if (signature !== expectedSignature) {
      throw new Error('Invalid token signature');
    }

    if (!encodedPayload) {
      throw new Error('Invalid token format');
    }

    const payload = JSON.parse(this.base64URLDecode(encodedPayload));
    
    if (payload.exp < Math.floor(Date.now() / 1000)) {
      throw new Error('Token expired');
    }

    return payload;
  }

  private async sign(data: string, secret: string): Promise<string> {
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );

    const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(data));
    return this.arrayBufferToBase64URL(signature);
  }

  private base64URLEncode(str: string): string {
    const encoder = new TextEncoder();
    const data = encoder.encode(str);
    return this.arrayBufferToBase64URL(data.buffer as ArrayBuffer);
  }

  private base64URLDecode(str: string): string {
    const decoder = new TextDecoder();
    const data = this.base64URLToArrayBuffer(str);
    return decoder.decode(data);
  }

  private arrayBufferToBase64URL(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.byteLength; i++) {
      const byte = bytes[i];
      if (byte !== undefined) {
        binary += String.fromCharCode(byte);
      }
    }
    return btoa(binary)
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=/g, '');
  }

  private base64URLToArrayBuffer(str: string): ArrayBuffer {
    const padded = str + '==='.slice((str.length + 3) % 4);
    const binary = atob(padded.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes.buffer;
  }
}
