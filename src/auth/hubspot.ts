import { generateState } from './encryption';

export interface HubSpotOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export interface HubSpotTokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  token_type: string;
  scope: string;
}

export interface HubSpotUserInfo {
  portalId?: number;
  appId?: number;
  userId?: number;
  user?: string;
  hubDomain?: string;
  scopes?: string[];
}

export class HubSpotOAuthService {
  private config: HubSpotOAuthConfig;
  private scopes: string[];

  constructor(config: HubSpotOAuthConfig) {
    this.config = config;
    // Essential scopes for HubSpot OAuth - removed 'social' scope that requires special permissions
    this.scopes = [
      'content','automation','timeline',
      'crm.objects.contacts.read',
      'crm.objects.contacts.write',
      'crm.objects.companies.read',
      'crm.objects.companies.write',
      'crm.objects.deals.read',
      'crm.objects.deals.write',
      'crm.lists.read',
      'crm.schemas.contacts.read',
      'crm.schemas.companies.read',
      'crm.schemas.deals.read'
    ];
    
    // Additional scopes you can add if your HubSpot account has access:
    // 'timeline' - Requires Marketing Hub Professional or higher
    // 'content' - Requires Marketing Hub Professional or higher  
    // 'social' - Requires Social Media Tools (not available in all plans)
    // 'automation' - Requires Marketing Hub Professional or higher
    // 'forms' - Usually available with Marketing Hub
    // 'tickets' - Requires Service Hub
    // 'files' - File manager access
    // 'communication_preferences.read' & 'communication_preferences.write'
  }

  generateAuthUrl(): { authUrl: string; state: string } {
    const state = generateState();
    const params = new URLSearchParams({
      client_id: this.config.clientId,
      redirect_uri: this.config.redirectUri,
      scope: this.scopes.join(' '),
      state,
    });

    const authUrl = `https://app.hubspot.com/oauth/authorize?${params.toString()}`;
    return { authUrl, state };
  }

  async exchangeCodeForTokens(code: string): Promise<HubSpotTokenResponse> {
    const response = await fetch('https://api.hubapi.com/oauth/v1/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
        redirect_uri: this.config.redirectUri,
        code,
      }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(`HubSpot OAuth token exchange failed: ${(error as any).message || 'Unknown error'}`);
    }

    return response.json();
  }

  async refreshAccessToken(refreshToken: string): Promise<HubSpotTokenResponse> {
    const response = await fetch('https://api.hubapi.com/oauth/v1/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
        refresh_token: refreshToken,
      }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(`HubSpot token refresh failed: ${(error as any).message || 'Unknown error'}`);
    }

    return response.json();
  }

  async getTokenInfo(accessToken: string): Promise<HubSpotUserInfo> {
    const response = await fetch('https://api.hubapi.com/oauth/v1/access-tokens/' + accessToken);

    if (!response.ok) {
      throw new Error('Failed to fetch HubSpot token info');
    }

    return response.json();
  }

  async revokeToken(token: string): Promise<void> {
    // HubSpot doesn't have a direct revoke endpoint, but tokens expire automatically
    // We can delete the stored credentials from our database instead
    console.log('HubSpot token revocation requested for token:', token.substring(0, 10) + '...');
  }

  // Contacts API methods
  async getContacts(accessToken: string, limit = 10, after?: string): Promise<any> {
    const url = new URL('https://api.hubapi.com/crm/v3/objects/contacts');
    url.searchParams.set('limit', limit.toString());
    url.searchParams.set('properties', 'email,firstname,lastname,company,phone,createdate,lastmodifieddate');
    
    if (after) {
      url.searchParams.set('after', after);
    }

    const response = await fetch(url.toString(), {
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
    });

    if (!response.ok) {
      throw new Error('Failed to fetch HubSpot contacts');
    }

    return response.json();
  }

  async getContact(accessToken: string, contactId: string): Promise<any> {
    const response = await fetch(
      `https://api.hubapi.com/crm/v3/objects/contacts/${contactId}?properties=email,firstname,lastname,company,phone,createdate,lastmodifieddate`,
      {
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
      }
    );

    if (!response.ok) {
      throw new Error('Failed to fetch HubSpot contact');
    }

    return response.json();
  }

  async createContact(accessToken: string, contactData: any): Promise<any> {
    const response = await fetch('https://api.hubapi.com/crm/v3/objects/contacts', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        properties: contactData,
      }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(`Failed to create HubSpot contact: ${(error as any).message || 'Unknown error'}`);
    }

    return response.json();
  }

  async updateContact(accessToken: string, contactId: string, contactData: any): Promise<any> {
    const response = await fetch(`https://api.hubapi.com/crm/v3/objects/contacts/${contactId}`, {
      method: 'PATCH',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        properties: contactData,
      }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(`Failed to update HubSpot contact: ${(error as any).message || 'Unknown error'}`);
    }

    return response.json();
  }

  // Companies API methods
  async getCompanies(accessToken: string, limit = 10, after?: string): Promise<any> {
    const url = new URL('https://api.hubapi.com/crm/v3/objects/companies');
    url.searchParams.set('limit', limit.toString());
    url.searchParams.set('properties', 'name,domain,industry,city,state,country');
    
    if (after) {
      url.searchParams.set('after', after);
    }

    const response = await fetch(url.toString(), {
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
    });

    if (!response.ok) {
      throw new Error('Failed to fetch HubSpot companies');
    }

    return response.json();
  }

  // Timeline events (activities)
  async getTimelineEvents(accessToken: string, objectType: string, objectId: string): Promise<any> {
    const response = await fetch(
      `https://api.hubapi.com/crm/v3/timeline/events?objectType=${objectType}&objectId=${objectId}`,
      {
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
      }
    );

    if (!response.ok) {
      throw new Error('Failed to fetch HubSpot timeline events');
    }

    return response.json();
  }

  async createTimelineEvent(accessToken: string, eventData: any): Promise<any> {
    const response = await fetch('https://api.hubapi.com/crm/v3/timeline/events', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(eventData),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(`Failed to create HubSpot timeline event: ${(error as any).message || 'Unknown error'}`);
    }

    return response.json();
  }
}
