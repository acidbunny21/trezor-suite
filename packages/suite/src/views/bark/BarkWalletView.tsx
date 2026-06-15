import { useCallback, useEffect, useRef, useState } from 'react';

import styled from 'styled-components';

import {
    type Balance,
    type Movement,
    type Wallet,
    getWallet,
    peekMnemonic,
    restoreMnemonic,
} from '@suite/bark-poc';
import {
    Banner,
    Button,
    Card,
    Column,
    Divider,
    Input,
    Modal,
    Row,
    SelectBar,
    Text,
} from '@trezor/components';
import { spacings } from '@trezor/theme';

// Monospace block for raw technical values (addresses, invoices, mnemonics),
// mirroring how Suite renders addresses.
const Mono = styled.code`
    word-break: break-all;
    font-family: monospace;
    font-size: 13px;
`;

// Two equal-width primary actions.
const Actions = styled.div`
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: ${spacings.md}px;

    > * {
        width: 100%;
    }
`;

type ActiveModal = 'send' | 'receive' | null;

// Buckets that increase when funds come in (arkoor lands in spendable; a paid
// Lightning invoice lands in claimableLightningReceive until claimed). Excludes
// outgoing/exit buckets so a send doesn't look like a receive.
const incomingTotal = (b: Balance): number =>
    b.spendableSats + b.claimableLightningReceiveSats + b.pendingInRoundSats + b.pendingBoardSats;

export const BarkWalletView = () => {
    const [wallet, setWallet] = useState<Wallet | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [modal, setModal] = useState<ActiveModal>(null);

    const [balance, setBalance] = useState<Balance | null>(null);
    const [address, setAddress] = useState<string | null>(null);
    const [history, setHistory] = useState<Movement[]>([]);
    const [mnemonic, setMnemonic] = useState<string | null>(peekMnemonic());

    const [sendMethod, setSendMethod] = useState<'ark' | 'lightning'>('ark');
    const [sendTo, setSendTo] = useState('');
    const [sendAmount, setSendAmount] = useState('');
    const [lnInvoice, setLnInvoice] = useState('');
    const [lnAmount, setLnAmount] = useState('');
    const [invoiceAmount, setInvoiceAmount] = useState('');
    const [invoice, setInvoice] = useState<string | null>(null);
    const [invoicePaymentHash, setInvoicePaymentHash] = useState<string | null>(null);
    const [invoiceSats, setInvoiceSats] = useState(0);
    // sats received while the Receive modal is open (drives the confirmation view)
    const [received, setReceived] = useState<number | null>(null);

    // Read by the long-lived notification loop, which is set up once and would
    // otherwise capture stale state.
    const receiveOpenRef = useRef(false);
    const incomingRef = useRef(0);

    const run = useCallback(
        async (fn: (w: Wallet) => Promise<void>) => {
            if (!wallet) return;
            setBusy(true);
            setError(null);
            try {
                await fn(wallet);
            } catch (e) {
                console.error('[bark] operation failed', e);
                setError(e instanceof Error ? e.message : String(e));
            } finally {
                setBusy(false);
            }
        },
        [wallet],
    );

    const refresh = useCallback(async (w: Wallet) => {
        const b = await w.balance();
        setBalance(b);
        incomingRef.current = incomingTotal(b);
        setHistory(await w.history());
    }, []);

    useEffect(() => {
        let cancelled = false;
        let notifications: ReturnType<Wallet['notifications']> | undefined;

        getWallet()
            .then(async w => {
                if (cancelled) return;
                setWallet(w);
                setMnemonic(peekMnemonic());
                setAddress(await w.newAddress());
                await refresh(w);

                // React to payments without user action: any movement created or
                // updated (an incoming arkoor/Lightning receive, or an outgoing
                // send settling) refreshes balance + history.
                notifications = w.notifications();
                while (!cancelled) {
                    const event = await notifications.nextNotification();
                    if (!event) break; // cancelled or stream shut down
                    if (event.type === 'MovementCreated' || event.type === 'MovementUpdated') {
                        const before = incomingRef.current;
                        await refresh(w);
                        const delta = incomingRef.current - before;
                        // Incoming funds while waiting on the Receive screen → it got paid.
                        if (delta > 0 && receiveOpenRef.current) {
                            setReceived(delta);
                        }
                    }
                }
            })
            .catch(e => {
                console.error('[bark] init failed', e);
                setError(e instanceof Error ? e.message : String(e));
            });

        return () => {
            cancelled = true;
            notifications?.cancelNextNotificationWait();
        };
    }, [refresh]);

    // A paid Lightning invoice lands in claimableLightningReceive (not spendable)
    // and isn't always announced by a movement notification, so poll the invoice
    // while the Receive modal shows it, then claim and confirm.
    useEffect(() => {
        if (modal !== 'receive' || received != null || !wallet || !invoicePaymentHash) return;

        const w = wallet;
        const hash = invoicePaymentHash;
        let stopped = false;
        let timer: ReturnType<typeof setTimeout>;

        const poll = async () => {
            try {
                if (await w.isInvoicePaid(hash)) {
                    await w.tryClaimLightningReceive({ paymentHash: hash, wait: true });
                    await refresh(w);
                    if (!stopped) setReceived(invoiceSats);

                    return;
                }
            } catch (e) {
                console.error('[bark] invoice poll failed', e);
            }
            if (!stopped) timer = setTimeout(poll, 2500);
        };
        timer = setTimeout(poll, 2500);

        return () => {
            stopped = true;
            clearTimeout(timer);
        };
    }, [modal, received, wallet, invoicePaymentHash, invoiceSats, refresh]);

    const openSend = () => {
        setSendMethod('ark');
        setSendTo('');
        setSendAmount('');
        setLnInvoice('');
        setLnAmount('');
        setModal('send');
    };

    const openReceive = () => {
        setInvoice(null);
        setInvoicePaymentHash(null);
        setInvoiceSats(0);
        setReceived(null);
        receiveOpenRef.current = true;
        setModal('receive');
    };

    const closeModal = () => {
        receiveOpenRef.current = false;
        setModal(null);
    };

    const onSync = () =>
        run(async w => {
            await w.sync();
            await refresh(w);
        });

    const onSend = () =>
        run(async w => {
            if (sendMethod === 'ark') {
                await w.sendArkoorPayment(sendTo.trim(), Number(sendAmount));
            } else {
                await w.payLightningInvoice({
                    invoice: lnInvoice.trim(),
                    amountSats: lnAmount ? Number(lnAmount) : undefined,
                    wait: true,
                });
            }
            await refresh(w);
            setModal(null);
        });

    const onCreateInvoice = () =>
        run(async w => {
            const inv = await w.bolt11Invoice({ amountSats: Number(invoiceAmount) });
            setInvoice(inv.invoice);
            setInvoicePaymentHash(inv.paymentHash);
            setInvoiceSats(inv.amountSats);
        });

    const onRestore = () => {
        const m = prompt('Restore from mnemonic:');
        if (m) {
            restoreMnemonic(m);
            location.reload();
        }
    };

    return (
        <Column gap={spacings.lg} alignItems="stretch">
            {error && <Banner intent="critical" description={error} />}

            {/* Balance */}
            <Card>
                <Row justifyContent="space-between" alignItems="flex-start">
                    <Column gap={spacings.xxs}>
                        <Text typographyStyle="hint" intent="neutral" priority="secondary">
                            Spendable
                        </Text>
                        <Text typographyStyle="titleMedium">
                            {balance ? `${balance.spendableSats.toLocaleString()} sats` : '…'}
                        </Text>
                        {balance && balance.pendingBoardSats > 0 && (
                            <Text typographyStyle="hint" priority="secondary">
                                + {balance.pendingBoardSats.toLocaleString()} pending board
                            </Text>
                        )}
                    </Column>
                    <Button
                        size="small"
                        intent="neutral"
                        priority="secondary"
                        onClick={onSync}
                        isDisabled={!wallet}
                        isLoading={busy}
                    >
                        Sync
                    </Button>
                </Row>
            </Card>

            {/* Primary actions */}
            <Actions>
                <Button onClick={openSend} isDisabled={!wallet}>
                    Send
                </Button>
                <Button onClick={openReceive} isDisabled={!wallet}>
                    Receive
                </Button>
            </Actions>

            {/* History */}
            <Card>
                <Column gap={spacings.sm}>
                    <Text typographyStyle="body-md-strong">History</Text>
                    {history.length === 0 && (
                        <Text typographyStyle="hint" priority="secondary">
                            No movements yet.
                        </Text>
                    )}
                    {history.map((m, i) => (
                        <Column key={m.id} gap={spacings.xxs}>
                            {i > 0 && <Divider />}
                            <Row justifyContent="space-between">
                                <Text typographyStyle="body-sm">
                                    {m.subsystemName} · {m.status}
                                </Text>
                                <Text typographyStyle="body-sm">
                                    {m.effectiveBalanceSats.toLocaleString()} sats
                                </Text>
                            </Row>
                            <Text typographyStyle="label" priority="secondary">
                                {m.createdAt}
                            </Text>
                        </Column>
                    ))}
                </Column>
            </Card>

            {/* Mnemonic (PoC utility) */}
            <Card>
                <Column gap={spacings.xs}>
                    <Text typographyStyle="hint" intent="warning">
                        Mnemonic (PoC only — stored in localStorage)
                    </Text>
                    <Mono>{mnemonic ?? '…'}</Mono>
                    <Row>
                        <Button size="small" intent="neutral" priority="secondary" onClick={onRestore}>
                            Restore…
                        </Button>
                    </Row>
                </Column>
            </Card>

            {modal === 'receive' && (
                <Modal heading="Receive" onCancel={closeModal} width={460}>
                    {received != null ? (
                        <Column gap={spacings.md} alignItems="center">
                            <Text typographyStyle="titleLarge" intent="brand">
                                +{received.toLocaleString()} sats
                            </Text>
                            <Text typographyStyle="hint" priority="secondary">
                                Payment received
                            </Text>
                            <Button onClick={closeModal}>Done</Button>
                        </Column>
                    ) : (
                        <Column gap={spacings.md} alignItems="stretch">
                            <Column gap={spacings.xs}>
                                <Text typographyStyle="hint" priority="secondary">
                                    Your Ark address
                                </Text>
                                <Mono>{address ?? '…'}</Mono>
                            </Column>
                            <Divider />
                            <Text typographyStyle="hint" priority="secondary">
                                Or request via Lightning
                            </Text>
                            <Row gap={spacings.sm} alignItems="flex-end">
                                <Input
                                    label="Amount (sats)"
                                    value={invoiceAmount}
                                    inputMode="numeric"
                                    onChange={e => setInvoiceAmount(e.target.value)}
                                />
                                <Button onClick={onCreateInvoice} isDisabled={busy || !invoiceAmount}>
                                    Invoice
                                </Button>
                            </Row>
                            {invoice && <Mono>{invoice}</Mono>}
                            <Text typographyStyle="hint" priority="secondary">
                                Waiting for payment…
                            </Text>
                        </Column>
                    )}
                </Modal>
            )}

            {modal === 'send' && (
                <Modal heading="Send" onCancel={closeModal} width={460}>
                    <Column gap={spacings.md} alignItems="stretch">
                        <SelectBar
                            selectedOption={sendMethod}
                            options={[
                                { label: 'Ark address', value: 'ark' },
                                { label: 'Lightning', value: 'lightning' },
                            ]}
                            onChange={value => setSendMethod(value as 'ark' | 'lightning')}
                        />
                        {sendMethod === 'ark' ? (
                            <>
                                <Input
                                    label="Recipient Ark address"
                                    value={sendTo}
                                    onChange={e => setSendTo(e.target.value)}
                                />
                                <Input
                                    label="Amount (sats)"
                                    value={sendAmount}
                                    inputMode="numeric"
                                    onChange={e => setSendAmount(e.target.value)}
                                />
                            </>
                        ) : (
                            <>
                                <Input
                                    label="Lightning invoice"
                                    value={lnInvoice}
                                    onChange={e => setLnInvoice(e.target.value)}
                                />
                                <Input
                                    label="Amount (sats — only for amountless invoices)"
                                    value={lnAmount}
                                    inputMode="numeric"
                                    onChange={e => setLnAmount(e.target.value)}
                                />
                            </>
                        )}
                        <Button
                            onClick={onSend}
                            isDisabled={
                                busy ||
                                (sendMethod === 'ark' ? !sendTo || !sendAmount : !lnInvoice)
                            }
                            isLoading={busy}
                        >
                            Send
                        </Button>
                    </Column>
                </Modal>
            )}
        </Column>
    );
};
