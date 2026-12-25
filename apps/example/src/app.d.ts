import type { GluonLocals } from 'gluon-cms/types';

declare global {
  namespace App {
    interface Locals extends GluonLocals {}
  }
}
