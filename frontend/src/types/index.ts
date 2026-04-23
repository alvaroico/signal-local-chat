export type Profile = {
  id: string;
  nickname: string;
  userCode: string;
  deviceId: string;
  deviceLabel: string;
};

export type Contact = {
  id: string;
  nickname: string;
  userCode: string;
};

export type StoredMessage = {
  id: string;
  conversationId: string;
  senderId: string;
  receiverId: string;
  ciphertext: string;
  messageType: string;
  createdAt: string;
};

export type WsEnvelope<T = unknown> = {
  type: string;
  requestId?: string;
  payload: T;
};
