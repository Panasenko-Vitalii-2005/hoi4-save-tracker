import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_ROUTE = Symbol('IS_PUBLIC_ROUTE');
export const LOCAL_SAVE_ACCESS = Symbol('LOCAL_SAVE_ACCESS');
export const BATCH_ACCOUNT_BINDING = Symbol('BATCH_ACCOUNT_BINDING');
export const EXPECTED_BATCH_ACCOUNT_HEADER = 'X-Expected-Batch-Account';
export const STORAGE_ACCOUNT_BINDING = Symbol('STORAGE_ACCOUNT_BINDING');
export const EXPECTED_STORAGE_ACCOUNT_HEADER = 'X-Expected-Storage-Account';
export const STORAGE_ACCOUNT_BOUND_HEADER = 'X-Storage-Account-Bound';

export const Public = () => SetMetadata(IS_PUBLIC_ROUTE, true);
export const LocalSaveRoute = () => SetMetadata(LOCAL_SAVE_ACCESS, 'route');
export const LocalSaveInput = () => SetMetadata(LOCAL_SAVE_ACCESS, 'input');
export const BindBatchAccount = (mode: 'always' | 'batch-response') =>
  SetMetadata(BATCH_ACCOUNT_BINDING, mode);
export const BindStorageAccount = (mode: 'required' | 'optional') =>
  SetMetadata(STORAGE_ACCOUNT_BINDING, mode);
