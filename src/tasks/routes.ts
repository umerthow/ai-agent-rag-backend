import { Hono } from 'hono';
import { DatabaseService } from '../database/supabase';
import { TaskManager } from './manager';

const tasks = new Hono();

// Get user's tasks
tasks.get('/', async (c) => {
  try {
    const payload = c.get('jwtPayload');
    const status = c.req.query('status');
    const page = parseInt(c.req.query('page') || '1');
    const limit = Math.min(parseInt(c.req.query('limit') || '20'), 100);

    const db = new DatabaseService(c.env);
    const userTasks = await db.getUserTasks(payload.sub, status);

    // Simple pagination (in production, implement proper offset/limit in DB query)
    const startIndex = (page - 1) * limit;
    const paginatedTasks = userTasks.slice(startIndex, startIndex + limit);

    return c.json({
      tasks: paginatedTasks.map(task => ({
        id: task.id,
        title: task.title,
        description: task.description,
        status: task.status,
        steps: task.result?.steps || [],
        createdAt: task.created_at,
        updatedAt: task.updated_at,
        completedAt: task.completed_at,
      })),
      pagination: {
        page,
        limit,
        total: userTasks.length,
        hasNext: startIndex + limit < userTasks.length,
      },
    });

  } catch (error) {
    return c.json({ 
      error: { 
        code: 'TASK_ERROR', 
        message: 'Failed to fetch tasks' 
      } 
    }, 500);
  }
});

// Get specific task details
tasks.get('/:taskId', async (c) => {
  try {
    const taskId = c.req.param('taskId');
    const payload = c.get('jwtPayload');

    const db = new DatabaseService(c.env);
    const task = await db.getTask(taskId);

    if (!task) {
      return c.json({ 
        error: { 
          code: 'NOT_FOUND', 
          message: 'Task not found' 
        } 
      }, 404);
    }

    // Verify task belongs to user
    if (task.user_id !== payload.sub) {
      return c.json({ 
        error: { 
          code: 'FORBIDDEN', 
          message: 'Access denied' 
        } 
      }, 403);
    }

    return c.json({
      id: task.id,
      title: task.title,
      description: task.description,
      status: task.status,
      result: task.result,
      steps: task.result?.steps || [],
      createdAt: task.created_at,
      updatedAt: task.updated_at,
      completedAt: task.completed_at,
    });

  } catch (error) {
    return c.json({ 
      error: { 
        code: 'TASK_ERROR', 
        message: 'Failed to fetch task details' 
      } 
    }, 500);
  }
});

// Create a new task
tasks.post('/', async (c) => {
  try {
    const payload = c.get('jwtPayload');
    const { title, description, steps } = await c.req.json();

    if (!title || !steps || !Array.isArray(steps)) {
      return c.json({ 
        error: { 
          code: 'INVALID_REQUEST', 
          message: 'Title and steps are required' 
        } 
      }, 400);
    }

    const taskManager = new TaskManager(c.env);
    const task = await taskManager.createTask(payload.sub, {
      title,
      description,
      steps,
    });

    // Start task execution in background (in production, use a queue)
    taskManager.executeTask(task.id).catch(error => {
      console.error('Task execution error:', error);
    });

    return c.json({
      success: true,
      task: {
        id: task.id,
        title: task.title,
        description: task.description,
        status: task.status,
        createdAt: task.created_at,
      },
    }, 201);

  } catch (error) {
    return c.json({ 
      error: { 
        code: 'TASK_ERROR', 
        message: 'Failed to create task' 
      } 
    }, 500);
  }
});

// Update task status
tasks.put('/:taskId/status', async (c) => {
  try {
    const taskId = c.req.param('taskId');
    const payload = c.get('jwtPayload');
    const { status } = await c.req.json();

    if (!['pending', 'in_progress', 'completed', 'failed'].includes(status)) {
      return c.json({ 
        error: { 
          code: 'INVALID_REQUEST', 
          message: 'Invalid status value' 
        } 
      }, 400);
    }

    const db = new DatabaseService(c.env);
    const task = await db.getTask(taskId);

    if (!task) {
      return c.json({ 
        error: { 
          code: 'NOT_FOUND', 
          message: 'Task not found' 
        } 
      }, 404);
    }

    if (task.user_id !== payload.sub) {
      return c.json({ 
        error: { 
          code: 'FORBIDDEN', 
          message: 'Access denied' 
        } 
      }, 403);
    }

    const updatedTask = await db.updateTask(taskId, { status });

    return c.json({
      success: true,
      task: {
        id: updatedTask.id,
        status: updatedTask.status,
        updatedAt: updatedTask.updated_at,
      },
    });

  } catch (error) {
    return c.json({ 
      error: { 
        code: 'TASK_ERROR', 
        message: 'Failed to update task status' 
      } 
    }, 500);
  }
});

// Cancel/delete a task
tasks.delete('/:taskId', async (c) => {
  try {
    const taskId = c.req.param('taskId');
    const payload = c.get('jwtPayload');

    const db = new DatabaseService(c.env);
    const task = await db.getTask(taskId);

    if (!task) {
      return c.json({ 
        error: { 
          code: 'NOT_FOUND', 
          message: 'Task not found' 
        } 
      }, 404);
    }

    if (task.user_id !== payload.sub) {
      return c.json({ 
        error: { 
          code: 'FORBIDDEN', 
          message: 'Access denied' 
        } 
      }, 403);
    }

    // Mark task as failed/cancelled
    await db.updateTask(taskId, { 
      status: 'failed',
      result: { ...task.result, cancelled: true },
    });

    return c.json({
      success: true,
      message: 'Task cancelled successfully',
    });

  } catch (error) {
    return c.json({ 
      error: { 
        code: 'TASK_ERROR', 
        message: 'Failed to cancel task' 
      } 
    }, 500);
  }
});

// Retry a failed task
tasks.post('/:taskId/retry', async (c) => {
  try {
    const taskId = c.req.param('taskId');
    const payload = c.get('jwtPayload');

    const db = new DatabaseService(c.env);
    const task = await db.getTask(taskId);

    if (!task) {
      return c.json({ 
        error: { 
          code: 'NOT_FOUND', 
          message: 'Task not found' 
        } 
      }, 404);
    }

    if (task.user_id !== payload.sub) {
      return c.json({ 
        error: { 
          code: 'FORBIDDEN', 
          message: 'Access denied' 
        } 
      }, 403);
    }

    if (task.status !== 'failed') {
      return c.json({ 
        error: { 
          code: 'INVALID_REQUEST', 
          message: 'Only failed tasks can be retried' 
        } 
      }, 400);
    }

    // Reset task status
    await db.updateTask(taskId, { status: 'pending' });

    // Retry task execution
    const taskManager = new TaskManager(c.env);
    taskManager.executeTask(taskId).catch(error => {
      console.error('Task retry error:', error);
    });

    return c.json({
      success: true,
      message: 'Task retry initiated',
    });

  } catch (error) {
    return c.json({ 
      error: { 
        code: 'TASK_ERROR', 
        message: 'Failed to retry task' 
      } 
    }, 500);
  }
});

export default tasks;
