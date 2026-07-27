import type {AuthUser} from './types';

// Augment Express's Request with fields our middleware attaches.
declare global {
  namespace Express {
    interface Request {
      correlationId?: string;
      // Populated by `authenticate` from the verified user JWT.
      user?: AuthUser;
    }
  }
}

export {};
