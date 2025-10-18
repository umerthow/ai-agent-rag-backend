import { Hono } from 'hono';
import { DatabaseService } from '../database/supabase';

const user = new Hono();

// Get current user profile
user.get('/me', async (c) => {
  try {
    const payload = c.get('jwtPayload');
    const db = new DatabaseService(c.env);
    
    const userData = await db.getUserById(payload.sub);
    if (!userData) {
      return c.json({ 
        error: { 
          code: 'USER_NOT_FOUND', 
          message: 'User not found' 
        } 
      }, 404);
    }

    return c.json({
      id: userData.id,
      email: userData.email,
      name: userData.name,
      picture: userData.picture,
      googleConnected: userData.google_connected,
      hubspotConnected: userData.hubspot_connected,
      preferences: userData.preferences,
      createdAt: userData.created_at,
      lastLogin: userData.last_login,
    });

  } catch (error) {
    return c.json({ 
      error: { 
        code: 'USER_ERROR', 
        message: 'Failed to fetch user data' 
      } 
    }, 500);
  }
});

// Update user preferences
user.put('/preferences', async (c) => {
  try {
    const payload = c.get('jwtPayload');
    const { timezone, notifications, ongoingInstructions } = await c.req.json();
    
    const db = new DatabaseService(c.env);
    
    const preferences = {
      timezone,
      notifications,
      ongoingInstructions,
    };

    const updatedUser = await db.updateUser(payload.sub, { preferences });

    return c.json({
      success: true,
      preferences: updatedUser.preferences,
    });

  } catch (error) {
    return c.json({ 
      error: { 
        code: 'UPDATE_ERROR', 
        message: 'Failed to update user preferences' 
      } 
    }, 500);
  }
});

// Delete user account
user.delete('/account', async (c) => {
  try {
    const payload = c.get('jwtPayload');
    const db = new DatabaseService(c.env);
    
    // Delete OAuth credentials
    await db.deleteOAuthCredentials(payload.sub, 'google');
    await db.deleteOAuthCredentials(payload.sub, 'hubspot');
    
    // In a real implementation, you'd also need to delete all user data
    // For now, we'll just mark the user as deleted or actually delete
    
    return c.json({
      success: true,
      message: 'Account deletion initiated',
    });

  } catch (error) {
    return c.json({ 
      error: { 
        code: 'DELETE_ERROR', 
        message: 'Failed to delete user account' 
      } 
    }, 500);
  }
});

export default user;
