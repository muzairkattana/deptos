export type SystemLoadingMode =
  | 'workspace'
  | 'auth'
  | 'public-form'
  | 'verify'
  | 'query';

export interface SystemLoadingDetail {
  index: string;
  title: string;
  detail: string;
}

export interface SystemLoadingDescriptor {
  mode: SystemLoadingMode;
  heading: string;
  subtitle: string;
  stageLabel: string;
  details: SystemLoadingDetail[];
}

export function resolveBootLoadingMode(params: {
  hasPublicForm: boolean;
  hasVerifyPass: boolean;
  hasQueryDesk: boolean;
}): SystemLoadingMode {
  if (params.hasPublicForm) return 'public-form';
  if (params.hasVerifyPass) return 'verify';
  if (params.hasQueryDesk) return 'query';
  return 'workspace';
}

export function getSystemLoadingDescriptor(
  mode: SystemLoadingMode
): SystemLoadingDescriptor {
  switch (mode) {
    case 'public-form':
      return {
        mode,
        heading: 'Opening Registration Form',
        subtitle:
          'Preparing live submission status, seat quotas, and department details.',
        stageLabel: 'Checking form availability and sync status…',
        details: [
          {
            index: '01',
            title: 'Live Availability',
            detail: 'Deadline & quota check',
          },
          {
            index: '02',
            title: 'Official QR Pass',
            detail: 'PNG & PDF on submit',
          },
          {
            index: '03',
            title: 'Direct Delivery',
            detail: 'Synced to department',
          },
        ],
      };

    case 'verify':
      return {
        mode,
        heading: 'Verifying Official Pass',
        subtitle:
          'Confirming participant reference code against live department records.',
        stageLabel: 'Validating registration credential…',
        details: [
          {
            index: '01',
            title: 'Credential Match',
            detail: 'Official reference lookup',
          },
          {
            index: '02',
            title: 'Verified Status',
            detail: 'Live record authenticity',
          },
          {
            index: '03',
            title: 'Pass Export',
            detail: 'Ready in PNG & PDF',
          },
        ],
      };

    case 'query':
      return {
        mode,
        heading: 'Opening Support Desk',
        subtitle:
          'Loading department contact details and form inquiry submission.',
        stageLabel: 'Connecting to student query desk…',
        details: [
          {
            index: '01',
            title: 'Direct Routing',
            detail: 'Delivered to coordinator',
          },
          {
            index: '02',
            title: 'Form Context',
            detail: 'Linked to event record',
          },
          {
            index: '03',
            title: 'Tracked Reply',
            detail: 'Official email follow-up',
          },
        ],
      };

    case 'auth':
      return {
        mode,
        heading: 'Verifying Portal Access',
        subtitle:
          'Confirming institutional sign-in state and active workspace permissions.',
        stageLabel: 'Validating secure portal session…',
        details: [
          {
            index: '01',
            title: 'Role Security',
            detail: 'University, dept & staff',
          },
          {
            index: '02',
            title: 'Live Cloud Sync',
            detail: 'Real-time record updates',
          },
          {
            index: '03',
            title: 'Protected Data',
            detail: 'Scoped workspace access',
          },
        ],
      };

    case 'workspace':
    default:
      return {
        mode: 'workspace',
        heading: 'Preparing Operations Suite',
        subtitle:
          'Loading departmental forms, participant records, and verification tools.',
        stageLabel: 'Restoring workspace storage and branding…',
        details: [
          {
            index: '01',
            title: 'Live Cloud Forms',
            detail: 'Quotas, deadlines & links',
          },
          {
            index: '02',
            title: 'Verified Passes',
            detail: 'QR badges & certificates',
          },
          {
            index: '03',
            title: 'Unified Records',
            detail: 'Attendance, logs & exports',
          },
        ],
      };
  }
}
