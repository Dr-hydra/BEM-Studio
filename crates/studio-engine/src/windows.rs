//! Keep the helper process tree tied to Studio (including on forced exit).
use std::mem;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::os::windows::process::CommandExt;
use std::process::{Child, Command};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

pub(crate) fn hide(cmd: &mut Command) {
    cmd.creation_flags(CREATE_NO_WINDOW);
}

pub(crate) struct Job {
    _handle: OwnedHandle,
}

impl Job {
    pub fn attach(child: &Child) -> Option<Self> {
        // A host already using restrictive jobs may disallow nesting. The
        // regular stdin-close and kill/wait path works independently of this.
        // SAFETY: The unnamed handle is new, checked before conversion into an
        // OwnedHandle, and non-inheritable. SetInformation copies the C layout
        // before returning; both borrowed handles remain live during assignment.
        unsafe {
            let raw = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if raw.is_null() {
                return None;
            }
            let handle = OwnedHandle::from_raw_handle(raw);
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                raw,
                JobObjectExtendedLimitInformation,
                (&info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                mem::size_of_val(&info) as u32,
            ) == 0
                || AssignProcessToJobObject(raw, child.as_raw_handle()) == 0
            {
                return None;
            }
            Some(Self { _handle: handle })
        }
    }
}
