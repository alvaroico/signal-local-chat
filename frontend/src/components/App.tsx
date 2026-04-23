import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { api, getSessionToken, setSessionToken } from '../api/client';
import type { Contact, Profile, StoredMessage, WsEnvelope } from '../types';
import { WsClient } from '../lib/ws';
import {
  acceptIncomingSession,
  decryptFromUser,
  encryptForUser,
  ensureSessionWithUser,
  hasSessionForUser,
  publishPreKeys
} from '../lib/signal-lite';

type UiMessage = StoredMessage & { plaintext?: string; failedToDecrypt?: boolean };

type BundleWaiter = {
  resolve: (value: { found: boolean; bundle?: any }) => void;
  reject: (reason?: unknown) => void;
};

export function App() {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [selectedContactId, setSelectedContactId] = useState<string>('');
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [nickname, setNickname] = useState('');
  const [contactCode, setContactCode] = useState('');
  const [text, setText] = useState('');
  const [error, setError] = useState<string>('');

  const wsRef = useRef<WsClient | null>(null);
  const waitersRef = useRef<Map<string, BundleWaiter>>(new Map());
  const messagesRef = useRef<HTMLDivElement | null>(null);
  const shouldStickToBottomRef = useRef(true);

  const selectedContact = useMemo(
    () => contacts.find((contact) => contact.id === selectedContactId) ?? null,
    [contacts, selectedContactId]
  );

  useEffect(() => {
    const bootstrap = async () => {
      try {
        const token = getSessionToken();
        if (!token) return;

        const me = await api.me();
        setProfile(me);
        const contactRes = await api.contacts();
        setContacts(contactRes.contacts);
      } catch {
        localStorage.removeItem('sessionToken');
      }
    };

    bootstrap().catch(console.error);
  }, []);

  useEffect(() => {
    if (!profile) return;

    const ws = new WsClient();
    wsRef.current = ws;

    ws.onMessage((envelope: WsEnvelope) => {
      if (envelope.type === 'signal:prekey_bundle:result' && envelope.requestId) {
        const waiter = waitersRef.current.get(envelope.requestId);
        if (waiter) {
          waiter.resolve(envelope.payload as any);
          waitersRef.current.delete(envelope.requestId);
        }
      }

      if (envelope.type === 'signal:session:incoming') {
        const payload = envelope.payload as { senderUserId: string; sessionData: string };
        acceptIncomingSession(payload.senderUserId, payload.sessionData);
      }

      if (envelope.type === 'chat:message:recv') {
        const payload = envelope.payload as StoredMessage;
        handleIncomingMessage(payload).catch(console.error);
      }

      if (envelope.type === 'chat:ack') {
        const payload = envelope.payload as StoredMessage;
        handleIncomingMessage(payload).catch(console.error);
      }
    });

    const token = getSessionToken();
    if (token) {
      ws.connect(token);
      publishPreKeys(ws).catch(console.error);
    }

    return () => {
      ws.close();
      wsRef.current = null;
    };
  }, [profile]);

  useEffect(() => {
    const container = messagesRef.current;
    if (!container) return;
    if (!shouldStickToBottomRef.current) return;
    container.scrollTop = container.scrollHeight;
  }, [messages]);

  const handleIncomingMessage = async (msg: StoredMessage) => {
    let plaintext = '';
    let failedToDecrypt = false;

    try {
      const sessionOwner = msg.senderId === profile?.id ? msg.receiverId : msg.senderId;
      plaintext = await decryptFromUser(sessionOwner, msg.ciphertext);
    } catch {
      failedToDecrypt = true;
    }

    setMessages((current) => {
      const existing = current.find((item) => item.id === msg.id);
      if (existing) return current;
      return [...current, { ...msg, plaintext, failedToDecrypt }];
    });
  };

  const onCreateProfile = async () => {
    setError('');
    try {
      const created = await api.initProfile(nickname);
      setSessionToken(created.sessionToken);
      const me = await api.me();
      setProfile(me);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const onAddContact = async () => {
    setError('');
    try {
      await api.addContact(contactCode);
      const contactRes = await api.contacts();
      setContacts(contactRes.contacts);
      setContactCode('');
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const loadMessages = async (contactId: string) => {
    const data = await api.messages(contactId);
    const parsed: UiMessage[] = await Promise.all(
      data.messages.map(async (msg: StoredMessage) => {
        try {
          const sessionOwner = msg.senderId === profile?.id ? msg.receiverId : msg.senderId;
          return { ...msg, plaintext: await decryptFromUser(sessionOwner, msg.ciphertext) };
        } catch {
          return { ...msg, failedToDecrypt: true };
        }
      })
    );
    setMessages(parsed);
  };

  const onSelectContact = async (contactId: string) => {
    setSelectedContactId(contactId);
    await loadMessages(contactId);
  };

  const waitBundleResult = async (requestId: string): Promise<{ found: boolean; bundle?: any }> => {
    return new Promise((resolve, reject) => {
      waitersRef.current.set(requestId, { resolve, reject });
      setTimeout(() => {
        if (waitersRef.current.has(requestId)) {
          waitersRef.current.delete(requestId);
          reject(new Error('bundle_timeout'));
        }
      }, 7000);
    });
  };

  const onSend = async () => {
    if (!profile || !selectedContact || !text || !wsRef.current) return;

    setError('');
    try {
      if (!hasSessionForUser(selectedContact.id)) {
        await ensureSessionWithUser(wsRef.current, profile.id, selectedContact.userCode, waitBundleResult);
      }

      const ciphertext = await encryptForUser(selectedContact.id, text);
      wsRef.current.send(
        'chat:message:send',
        {
          receiverUserId: selectedContact.id,
          ciphertext,
          messageType: 'aes-gcm-v1'
        },
        crypto.randomUUID()
      );
      setText('');
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const onMessagesScroll = () => {
    const container = messagesRef.current;
    if (!container) return;
    const distanceFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
    shouldStickToBottomRef.current = distanceFromBottom < 24;
  };

  const onComposerKeyDown = async (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter') return;
    if (event.ctrlKey) return;
    event.preventDefault();
    if (!text.trim()) return;
    await onSend();
  };

  if (!profile) {
    return (
      <main className="shell">
        <section className="panel">
          <h1>Signal Local Chat</h1>
          <p>Crie seu perfil para gerar seu codigo unico.</p>
          <input value={nickname} onChange={(event) => setNickname(event.target.value)} placeholder="Seu apelido" />
          <button type="button" onClick={onCreateProfile} disabled={nickname.length < 2}>
            Criar perfil
          </button>
          {error ? <small className="error">{error}</small> : null}
        </section>
      </main>
    );
  }

  return (
    <main className="app-grid">
      <aside className="sidebar">
        <h2>{profile.nickname}</h2>
        <p className="code">Codigo: {profile.userCode}</p>

        <div className="add-contact">
          <input
            value={contactCode}
            onChange={(event) => setContactCode(event.target.value.toUpperCase())}
            placeholder="Codigo do contato"
          />
          <button type="button" onClick={onAddContact}>
            Adicionar
          </button>
        </div>

        <ul>
          {contacts.map((contact) => (
            <li key={contact.id}>
              <button
                type="button"
                className={contact.id === selectedContactId ? 'active' : ''}
                onClick={() => onSelectContact(contact.id)}
              >
                {contact.nickname} ({contact.userCode})
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <section className="chat">
        <header>
          <h3>{selectedContact ? `Conversa com ${selectedContact.nickname}` : 'Selecione um contato'}</h3>
        </header>

        <div ref={messagesRef} className="messages" onScroll={onMessagesScroll}>
          {messages.map((msg) => {
            const mine = msg.senderId === profile.id;
            return (
              <article key={msg.id} className={mine ? 'mine' : 'other'}>
                <p>{msg.failedToDecrypt ? '[mensagem cifrada nao decodificada]' : msg.plaintext}</p>
                <time>{new Date(msg.createdAt).toLocaleTimeString()}</time>
              </article>
            );
          })}
        </div>

        <footer>
          <textarea
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              void onComposerKeyDown(event);
            }}
            placeholder="Digite sua mensagem"
            disabled={!selectedContact}
          />
          <button type="button" onClick={onSend} disabled={!selectedContact || !text.trim()}>
            Enviar
          </button>
        </footer>

        {error ? <small className="error">{error}</small> : null}
      </section>
    </main>
  );
}
