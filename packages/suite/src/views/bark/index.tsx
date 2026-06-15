import { Translation } from '@suite/intl';

import { PageHeader } from 'src/components/suite/layouts/SuiteLayout';
import { BasicName } from 'src/components/suite/layouts/SuiteLayout/PageHeader/PageNames/BasicName';
import { useLayout } from 'src/hooks/suite';

import { BarkWalletView } from './BarkWalletView';

// PoC: renders the bark (Ark) wallet inside Suite's standard layout
// (sidebar + page header), styled with @trezor/components so it looks native.
const BarkView = () => {
    useLayout(
        'Bark',
        <PageHeader>
            <BasicName>
                <Translation id="TR_BARK_POC" />
            </BasicName>
        </PageHeader>,
    );

    return <BarkWalletView />;
};

export default BarkView;
