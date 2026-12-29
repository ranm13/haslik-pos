/**
 * Contract between the page (src/ui) and the server function `api(request)`,
 * called with google.script.run. See docs/API.md.
 */
import type { Agorot } from './money';

export type Role = 'bar' | 'admin';

export type ErrorCode =
  | 'PIN_REQUIRED' | 'RATE_LIMITED' | 'FORBIDDEN'
  | 'VALIDATION' | 'NOT_FOUND' | 'CONFLICT' | 'BUSY' | 'NOT_CONFIGURED' | 'INTERNAL';

export interface ApiError { code: ErrorCode; message: string }
export type ApiResponse<T> = { ok: true; data: T } | { ok: false; error: ApiError };

export interface Auth { pin?: string }

export interface ApiRequest<P = unknown> {
  action: ActionName;
  payload?: P;
  auth?: Auth;
  clientTxId?: string;
}

/* ---------- domain DTOs ---------- */

export interface Period { key: string; title: string; start: string /* dd/MM/yyyy HH:mm */ }

export interface CardType { name: string; priceAgorot: Agorot }

export interface Member {
  id: string;          // memberId (stage 2+) — before stage 2 this is the legacy key
  first: string;
  last: string;
  display: string;
  guest: boolean;
}

export interface MemberAdmin extends Member {
  status: 'active' | 'inactive' | 'merged';
  source: 'EXTERNAL' | 'GUEST' | 'MANUAL';
  externalKey: string;
  phone: string;
  mergedInto: string;
}

export interface RecentSale {
  id: string;
  time: string;
  name: string;
  cardType: string;
  qty: number;
  totalAgorot: Agorot;
  note: string;
  inList: boolean;
  voided: boolean;
  canUndo: boolean;
}

export interface ShiftState { date: string; cards: number; amountAgorot: Agorot; recent: RecentSale[] }

export type ExpenseType = 'EXPENSE' | 'CREDIT';

export interface ExpenseItem { id: string; date: string /* dd/MM */; dateIso: string /* yyyy-MM-dd, for editing */; desc: string; amountAgorot: Agorot; type: ExpenseType }

export interface ExpensesState {
  items: ExpenseItem[];
  expensesAgorot: Agorot;
  creditsAgorot: Agorot;
  netAgorot: Agorot;
  periodTitle: string;
  warning?: string;
}

export interface Todo { id: string; text: string; done: boolean; date: string; qty: number | null /* amount to buy */; itemId: string /* inventory item, '' for manual lines */ }

export interface InventoryItem { id: string; name: string; amount: number }
/** Inventory writes return both lists: a decrease also changes the shortages list. */
export interface InventoryResult { inventory: InventoryItem[]; todos: Todo[] }

export interface Product {
  productId: string;
  name: string;
  category: string;
  priceAgorot: Agorot;
  active: boolean;
  sortOrder: number;
  trackStock: boolean;
  minLevel: number;
  isOpenPrice: boolean;
}
export type ProductInput = Omit<Product, 'productId'> & { productId?: string };

export interface InitData {
  role: Role;
  pubName: string;
  version: string;
  period: Period;
  cardTypes: CardType[];
  members?: Member[]; // omitted when the page asked withMembers:false
  shift: ShiftState;
  todos: Todo[];
  inventory: InventoryItem[];
  expenses?: ExpensesState;
  reportUrl?: string;
  nfc?: boolean; // NFC is configured (D31) → the POS tab is shown
  pos?: { catalog: PosItem[]; recent: PosRecent[] };
}

/** NFC (D31): the latest phone scan, `seq` = its row in the scans sheet. */
export interface NfcPoll { seq: number; scan: { tagId: string } | null }

/* ---------- NFC cashier (D32) ---------- */
export interface PosItem { id: string; category: string; name: string; priceAgorot: Agorot }
export interface PosRecent {
  id: string;            // action id (clientTxId of the charge)
  time: string;
  name: string;
  desc: string;
  totalAgorot: Agorot;   // charged
  topUpAgorot: Agorot;   // topped up in the same action
  voided: boolean;
  canUndo: boolean;
}
export interface PosChargeInput { tagId: string; items: { id: string; qty: number }[]; memberId?: string; topUps?: number }
export type PosChargeResult =
  | { status: 'needMember' }
  | { status: 'needTopUp'; name: string; balanceAgorot: Agorot; totalAgorot: Agorot; topUps: number; topUpAgorot: Agorot }
  | { status: 'done'; name: string; desc: string; totalAgorot: Agorot; topUpAgorot: Agorot; balanceAgorot: Agorot; recent: PosRecent[] };
export type PosLookup = { known: false } | { known: true; name: string; balanceAgorot: Agorot; active: boolean };

export interface SyncCandidate { externalKey: string; first: string; last: string }
export interface SyncPreview {
  externalCount: number;
  toAdd: SyncCandidate[];
  toDeactivate: { memberId: string; display: string; externalKey: string }[];
  renameSuggestions: { memberId: string; fromKey: string; toKey: string; reason: string }[];
  unchanged: number;
}
export interface SyncResult { added: number; deactivated: number; renamed: number; reactivated: number }

/* ---------- actions ---------- */

/** Stage 1 actions. Later stages add theirs here (members sync: stage 2, products: stage 4). */
export interface ActionMap {
  'session.init': { payload: { withMembers?: boolean } | void; result: InitData }; // withMembers:false = the page already has this shift's list
  'members.list': { payload: void; result: Member[] };
  'shift.get': { payload: void; result: ShiftState };
  'sale.create': { payload: SaleInput; result: ShiftState };
  'sale.void': { payload: { saleId: string }; result: ShiftState };
  'expense.list': { payload: void; result: ExpensesState };
  'expense.create': { payload: ExpenseInput; result: ExpensesState };
  'expense.void': { payload: { expenseId: string }; result: ExpensesState };
  'expense.update': { payload: ExpenseInput & { expenseId: string }; result: ExpensesState };
  'report.refresh': { payload: void; result: { url: string } };
  'todo.list': { payload: void; result: Todo[] };
  'todo.create': { payload: { text: string; qty?: number | null }; result: Todo[] };
  'todo.update': { payload: { todoId: string; text?: string; done?: boolean; qty?: number | null }; result: Todo[] };
  'todo.delete': { payload: { todoId: string }; result: Todo[] };
  'inventory.list': { payload: void; result: InventoryItem[] };
  'inventory.create': { payload: { name: string; amount: number }; result: InventoryResult };
  'inventory.setAmount': { payload: { itemId: string; amount: number }; result: InventoryResult };
  'inventory.delete': { payload: { itemId: string }; result: InventoryResult };
  'nfc.poll': { payload: { after: number }; result: NfcPoll };
  'nfc.wait': { payload: { after: number }; result: NfcPoll }; // waits up to 20 s for a new scan
  'pos.charge': { payload: PosChargeInput; result: PosChargeResult };
  'pos.undo': { payload: { actionId: string }; result: PosRecent[] };
  'pos.lookup': { payload: { tagId: string }; result: PosLookup };
  'pos.recent': { payload: void; result: PosRecent[] };
  'pos.catalog': { payload: void; result: PosItem[] };
  'pos.assignTag': { payload: { tagId: string; memberId: string }; result: { name: string } };
  'pos.unlinkTag': { payload: { tagId: string }; result: { ok: true } };
}
export type ActionName = keyof ActionMap;

export interface SaleInput {
  memberId?: string;
  guest?: { first: string; last: string };
  cardType: string;
  qty: number;
  note?: string;
}

export interface ExpenseInput { date: string; desc: string; amountAgorot: Agorot; type?: ExpenseType }

export interface SyncApplyInput {
  add: string[];
  deactivate: string[];
  renames: { memberId: string; externalKey: string }[];
}

/** Actions that require the admin role (admin PIN or the owner's Google account). */
export const ADMIN_ACTIONS: readonly ActionName[] = [
  'expense.list', 'expense.create', 'expense.update', 'expense.void', 'report.refresh',
  // staff (bar PIN) see only selling and the shopping list (D33)
  'inventory.list', 'inventory.create', 'inventory.setAmount', 'inventory.delete',
  'nfc.poll', 'nfc.wait', 'pos.charge', 'pos.undo', 'pos.lookup', 'pos.recent', 'pos.catalog', 'pos.assignTag', 'pos.unlinkTag',
];
