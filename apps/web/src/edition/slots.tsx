import { Navigate } from 'react-router';
import { composition } from './index.js';

// Stable component identities retain settings drafts across navigation and locale changes.
export const BillingSettings = composition.BillingSettings ?? (() => null);
export const OperatorLink = composition.OperatorLink ?? (() => null);
export const OperatorRoute = composition.OperatorRoute ?? (() => <Navigate to="/" replace />);

export const AccountBillingSettings =
  composition.AccountBillingSettings ?? (() => <Navigate to="/" replace />);
export const SessionNavigation = composition.SessionNavigation ?? (() => null);
