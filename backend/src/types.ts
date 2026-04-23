export type Session = {
  sessionToken: string;
  userId: string;
  deviceId: string;
};

export type WsEnvelope<T = unknown> = {
  type: string;
  requestId?: string;
  payload: T;
};

export type PreKey = {
  keyId: number;
  publicKey: string;
  signature?: string;
};

export type PreKeyBundle = {
  userCode: string;
  userId: string;
  deviceId: string;
  identityKey: string;
  registrationId: number;
  signedPreKey: PreKey;
  kyberPreKey: PreKey;
  oneTimePreKeys: PreKey[];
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
