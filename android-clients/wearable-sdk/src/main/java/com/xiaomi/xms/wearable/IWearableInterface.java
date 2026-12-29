/*
 * This file is auto-generated.  DO NOT MODIFY.
 * Using: C:\\Users\\Administrator\\AppData\\Local\\Android\\Sdk\\build-tools\\36.1.0\\aidl.exe -pC:\\Users\\Administrator\\AppData\\Local\\Android\\Sdk\\platforms\\android-36\\framework.aidl -IC:\\Users\\Administrator\\AppData\\Local\\Temp\\kemiholo-aidl-gen\\in -oC:\\Users\\Administrator\\AppData\\Local\\Temp\\kemiholo-aidl-gen\\out C:\\Users\\Administrator\\AppData\\Local\\Temp\\kemiholo-aidl-gen\\in\\com\\xiaomi\\xms\\wearable\\IWearableInterface.aidl
 *
 * DO NOT CHECK THIS FILE INTO A CODE TREE (e.g. git, etc..).
 * ALWAYS GENERATE THIS FILE FROM UPDATED AIDL COMPILER
 * AS A BUILD INTERMEDIATE ONLY. THIS IS NOT SOURCE CODE.
 */
package com.xiaomi.xms.wearable;
public interface IWearableInterface extends android.os.IInterface
{
  /** Default implementation for IWearableInterface. */
  public static class Default implements com.xiaomi.xms.wearable.IWearableInterface
  {
    @Override public int getServiceApiLevel() throws android.os.RemoteException
    {
      return 0;
    }
    @Override public void checkPermission(java.lang.String id, com.xiaomi.xms.wearable.auth.Permission permission, com.xiaomi.xms.wearable.auth.IPermissionCheckCallback listener) throws android.os.RemoteException
    {
    }
    @Override public void checkPermissions(java.lang.String id, com.xiaomi.xms.wearable.auth.Permission[] permissions, com.xiaomi.xms.wearable.auth.IPermissionsCheckCallback listener) throws android.os.RemoteException
    {
    }
    @Override public void requestPermission(java.lang.String id, com.xiaomi.xms.wearable.auth.Permission[] permissions, com.xiaomi.xms.wearable.auth.IPermissionCallback listener) throws android.os.RemoteException
    {
    }
    @Override public void getConnectedNodes(com.xiaomi.xms.wearable.node.INodeCallback callback) throws android.os.RemoteException
    {
    }
    @Override public void isWearAppInstalled(java.lang.String packageName, com.xiaomi.xms.wearable.node.IWearAppInstalledCallback callback) throws android.os.RemoteException
    {
    }
    @Override public void launchWearApp(java.lang.String id, java.lang.String packageName, com.xiaomi.xms.wearable.node.IWearAppLaunchedCallback callback) throws android.os.RemoteException
    {
    }
    @Override public void query(java.lang.String id, com.xiaomi.xms.wearable.node.DataItem item, com.xiaomi.xms.wearable.node.IDataCallback callback) throws android.os.RemoteException
    {
    }
    @Override public void subscribe(java.lang.String id, com.xiaomi.xms.wearable.node.DataItem item, com.xiaomi.xms.wearable.node.IDataListener listener) throws android.os.RemoteException
    {
    }
    @Override public void unsubscribe(java.lang.String id, com.xiaomi.xms.wearable.node.DataItem item) throws android.os.RemoteException
    {
    }
    @Override public void sendMessage(java.lang.String id, byte[] data, com.xiaomi.xms.wearable.message.IMessageCallback callback) throws android.os.RemoteException
    {
    }
    @Override public void addListener(java.lang.String id, com.xiaomi.xms.wearable.message.IMessageListener listener, com.xiaomi.xms.wearable.message.IMessageCallback callback) throws android.os.RemoteException
    {
    }
    @Override public void removeListener(java.lang.String id, com.xiaomi.xms.wearable.message.IMessageCallback callback) throws android.os.RemoteException
    {
    }
    @Override public void setServiceConnectedListener(com.xiaomi.xms.wearable.IServiceConnectedListener listener) throws android.os.RemoteException
    {
    }
    @Override public void sendNotify(java.lang.String id, com.xiaomi.xms.wearable.notify.NotificationData data, com.xiaomi.xms.wearable.notify.INotifyCallback callback) throws android.os.RemoteException
    {
    }
    @Override
    public android.os.IBinder asBinder() {
      return null;
    }
  }
  /** Local-side IPC implementation stub class. */
  public static abstract class Stub extends android.os.Binder implements com.xiaomi.xms.wearable.IWearableInterface
  {
    /** Construct the stub and attach it to the interface. */
    @SuppressWarnings("this-escape")
    public Stub()
    {
      this.attachInterface(this, DESCRIPTOR);
    }
    /**
     * Cast an IBinder object into an com.xiaomi.xms.wearable.IWearableInterface interface,
     * generating a proxy if needed.
     */
    public static com.xiaomi.xms.wearable.IWearableInterface asInterface(android.os.IBinder obj)
    {
      if ((obj==null)) {
        return null;
      }
      android.os.IInterface iin = obj.queryLocalInterface(DESCRIPTOR);
      if (((iin!=null)&&(iin instanceof com.xiaomi.xms.wearable.IWearableInterface))) {
        return ((com.xiaomi.xms.wearable.IWearableInterface)iin);
      }
      return new com.xiaomi.xms.wearable.IWearableInterface.Stub.Proxy(obj);
    }
    @Override public android.os.IBinder asBinder()
    {
      return this;
    }
    @Override public boolean onTransact(int code, android.os.Parcel data, android.os.Parcel reply, int flags) throws android.os.RemoteException
    {
      java.lang.String descriptor = DESCRIPTOR;
      if (code >= android.os.IBinder.FIRST_CALL_TRANSACTION && code <= android.os.IBinder.LAST_CALL_TRANSACTION) {
        data.enforceInterface(descriptor);
      }
      if (code == INTERFACE_TRANSACTION) {
        reply.writeString(descriptor);
        return true;
      }
      switch (code)
      {
        case TRANSACTION_getServiceApiLevel:
        {
          int _result = this.getServiceApiLevel();
          reply.writeNoException();
          reply.writeInt(_result);
          break;
        }
        case TRANSACTION_checkPermission:
        {
          java.lang.String _arg0;
          _arg0 = data.readString();
          com.xiaomi.xms.wearable.auth.Permission _arg1;
          _arg1 = _Parcel.readTypedObject(data, com.xiaomi.xms.wearable.auth.Permission.CREATOR);
          com.xiaomi.xms.wearable.auth.IPermissionCheckCallback _arg2;
          _arg2 = com.xiaomi.xms.wearable.auth.IPermissionCheckCallback.Stub.asInterface(data.readStrongBinder());
          this.checkPermission(_arg0, _arg1, _arg2);
          reply.writeNoException();
          break;
        }
        case TRANSACTION_checkPermissions:
        {
          java.lang.String _arg0;
          _arg0 = data.readString();
          com.xiaomi.xms.wearable.auth.Permission[] _arg1;
          _arg1 = data.createTypedArray(com.xiaomi.xms.wearable.auth.Permission.CREATOR);
          com.xiaomi.xms.wearable.auth.IPermissionsCheckCallback _arg2;
          _arg2 = com.xiaomi.xms.wearable.auth.IPermissionsCheckCallback.Stub.asInterface(data.readStrongBinder());
          this.checkPermissions(_arg0, _arg1, _arg2);
          reply.writeNoException();
          break;
        }
        case TRANSACTION_requestPermission:
        {
          java.lang.String _arg0;
          _arg0 = data.readString();
          com.xiaomi.xms.wearable.auth.Permission[] _arg1;
          _arg1 = data.createTypedArray(com.xiaomi.xms.wearable.auth.Permission.CREATOR);
          com.xiaomi.xms.wearable.auth.IPermissionCallback _arg2;
          _arg2 = com.xiaomi.xms.wearable.auth.IPermissionCallback.Stub.asInterface(data.readStrongBinder());
          this.requestPermission(_arg0, _arg1, _arg2);
          reply.writeNoException();
          break;
        }
        case TRANSACTION_getConnectedNodes:
        {
          com.xiaomi.xms.wearable.node.INodeCallback _arg0;
          _arg0 = com.xiaomi.xms.wearable.node.INodeCallback.Stub.asInterface(data.readStrongBinder());
          this.getConnectedNodes(_arg0);
          reply.writeNoException();
          break;
        }
        case TRANSACTION_isWearAppInstalled:
        {
          java.lang.String _arg0;
          _arg0 = data.readString();
          com.xiaomi.xms.wearable.node.IWearAppInstalledCallback _arg1;
          _arg1 = com.xiaomi.xms.wearable.node.IWearAppInstalledCallback.Stub.asInterface(data.readStrongBinder());
          this.isWearAppInstalled(_arg0, _arg1);
          reply.writeNoException();
          break;
        }
        case TRANSACTION_launchWearApp:
        {
          java.lang.String _arg0;
          _arg0 = data.readString();
          java.lang.String _arg1;
          _arg1 = data.readString();
          com.xiaomi.xms.wearable.node.IWearAppLaunchedCallback _arg2;
          _arg2 = com.xiaomi.xms.wearable.node.IWearAppLaunchedCallback.Stub.asInterface(data.readStrongBinder());
          this.launchWearApp(_arg0, _arg1, _arg2);
          reply.writeNoException();
          break;
        }
        case TRANSACTION_query:
        {
          java.lang.String _arg0;
          _arg0 = data.readString();
          com.xiaomi.xms.wearable.node.DataItem _arg1;
          _arg1 = _Parcel.readTypedObject(data, com.xiaomi.xms.wearable.node.DataItem.CREATOR);
          com.xiaomi.xms.wearable.node.IDataCallback _arg2;
          _arg2 = com.xiaomi.xms.wearable.node.IDataCallback.Stub.asInterface(data.readStrongBinder());
          this.query(_arg0, _arg1, _arg2);
          reply.writeNoException();
          break;
        }
        case TRANSACTION_subscribe:
        {
          java.lang.String _arg0;
          _arg0 = data.readString();
          com.xiaomi.xms.wearable.node.DataItem _arg1;
          _arg1 = _Parcel.readTypedObject(data, com.xiaomi.xms.wearable.node.DataItem.CREATOR);
          com.xiaomi.xms.wearable.node.IDataListener _arg2;
          _arg2 = com.xiaomi.xms.wearable.node.IDataListener.Stub.asInterface(data.readStrongBinder());
          this.subscribe(_arg0, _arg1, _arg2);
          reply.writeNoException();
          break;
        }
        case TRANSACTION_unsubscribe:
        {
          java.lang.String _arg0;
          _arg0 = data.readString();
          com.xiaomi.xms.wearable.node.DataItem _arg1;
          _arg1 = _Parcel.readTypedObject(data, com.xiaomi.xms.wearable.node.DataItem.CREATOR);
          this.unsubscribe(_arg0, _arg1);
          reply.writeNoException();
          break;
        }
        case TRANSACTION_sendMessage:
        {
          java.lang.String _arg0;
          _arg0 = data.readString();
          byte[] _arg1;
          _arg1 = data.createByteArray();
          com.xiaomi.xms.wearable.message.IMessageCallback _arg2;
          _arg2 = com.xiaomi.xms.wearable.message.IMessageCallback.Stub.asInterface(data.readStrongBinder());
          this.sendMessage(_arg0, _arg1, _arg2);
          reply.writeNoException();
          break;
        }
        case TRANSACTION_addListener:
        {
          java.lang.String _arg0;
          _arg0 = data.readString();
          com.xiaomi.xms.wearable.message.IMessageListener _arg1;
          _arg1 = com.xiaomi.xms.wearable.message.IMessageListener.Stub.asInterface(data.readStrongBinder());
          com.xiaomi.xms.wearable.message.IMessageCallback _arg2;
          _arg2 = com.xiaomi.xms.wearable.message.IMessageCallback.Stub.asInterface(data.readStrongBinder());
          this.addListener(_arg0, _arg1, _arg2);
          reply.writeNoException();
          break;
        }
        case TRANSACTION_removeListener:
        {
          java.lang.String _arg0;
          _arg0 = data.readString();
          com.xiaomi.xms.wearable.message.IMessageCallback _arg1;
          _arg1 = com.xiaomi.xms.wearable.message.IMessageCallback.Stub.asInterface(data.readStrongBinder());
          this.removeListener(_arg0, _arg1);
          reply.writeNoException();
          break;
        }
        case TRANSACTION_setServiceConnectedListener:
        {
          com.xiaomi.xms.wearable.IServiceConnectedListener _arg0;
          _arg0 = com.xiaomi.xms.wearable.IServiceConnectedListener.Stub.asInterface(data.readStrongBinder());
          this.setServiceConnectedListener(_arg0);
          reply.writeNoException();
          break;
        }
        case TRANSACTION_sendNotify:
        {
          java.lang.String _arg0;
          _arg0 = data.readString();
          com.xiaomi.xms.wearable.notify.NotificationData _arg1;
          _arg1 = _Parcel.readTypedObject(data, com.xiaomi.xms.wearable.notify.NotificationData.CREATOR);
          com.xiaomi.xms.wearable.notify.INotifyCallback _arg2;
          _arg2 = com.xiaomi.xms.wearable.notify.INotifyCallback.Stub.asInterface(data.readStrongBinder());
          this.sendNotify(_arg0, _arg1, _arg2);
          reply.writeNoException();
          break;
        }
        default:
        {
          return super.onTransact(code, data, reply, flags);
        }
      }
      return true;
    }
    private static class Proxy implements com.xiaomi.xms.wearable.IWearableInterface
    {
      private android.os.IBinder mRemote;
      Proxy(android.os.IBinder remote)
      {
        mRemote = remote;
      }
      @Override public android.os.IBinder asBinder()
      {
        return mRemote;
      }
      public java.lang.String getInterfaceDescriptor()
      {
        return DESCRIPTOR;
      }
      @Override public int getServiceApiLevel() throws android.os.RemoteException
      {
        android.os.Parcel _data = android.os.Parcel.obtain();
        android.os.Parcel _reply = android.os.Parcel.obtain();
        int _result;
        try {
          _data.writeInterfaceToken(DESCRIPTOR);
          boolean _status = mRemote.transact(Stub.TRANSACTION_getServiceApiLevel, _data, _reply, 0);
          _reply.readException();
          _result = _reply.readInt();
        }
        finally {
          _reply.recycle();
          _data.recycle();
        }
        return _result;
      }
      @Override public void checkPermission(java.lang.String id, com.xiaomi.xms.wearable.auth.Permission permission, com.xiaomi.xms.wearable.auth.IPermissionCheckCallback listener) throws android.os.RemoteException
      {
        android.os.Parcel _data = android.os.Parcel.obtain();
        android.os.Parcel _reply = android.os.Parcel.obtain();
        try {
          _data.writeInterfaceToken(DESCRIPTOR);
          _data.writeString(id);
          _Parcel.writeTypedObject(_data, permission, 0);
          _data.writeStrongInterface(listener);
          boolean _status = mRemote.transact(Stub.TRANSACTION_checkPermission, _data, _reply, 0);
          _reply.readException();
        }
        finally {
          _reply.recycle();
          _data.recycle();
        }
      }
      @Override public void checkPermissions(java.lang.String id, com.xiaomi.xms.wearable.auth.Permission[] permissions, com.xiaomi.xms.wearable.auth.IPermissionsCheckCallback listener) throws android.os.RemoteException
      {
        android.os.Parcel _data = android.os.Parcel.obtain();
        android.os.Parcel _reply = android.os.Parcel.obtain();
        try {
          _data.writeInterfaceToken(DESCRIPTOR);
          _data.writeString(id);
          _data.writeTypedArray(permissions, 0);
          _data.writeStrongInterface(listener);
          boolean _status = mRemote.transact(Stub.TRANSACTION_checkPermissions, _data, _reply, 0);
          _reply.readException();
        }
        finally {
          _reply.recycle();
          _data.recycle();
        }
      }
      @Override public void requestPermission(java.lang.String id, com.xiaomi.xms.wearable.auth.Permission[] permissions, com.xiaomi.xms.wearable.auth.IPermissionCallback listener) throws android.os.RemoteException
      {
        android.os.Parcel _data = android.os.Parcel.obtain();
        android.os.Parcel _reply = android.os.Parcel.obtain();
        try {
          _data.writeInterfaceToken(DESCRIPTOR);
          _data.writeString(id);
          _data.writeTypedArray(permissions, 0);
          _data.writeStrongInterface(listener);
          boolean _status = mRemote.transact(Stub.TRANSACTION_requestPermission, _data, _reply, 0);
          _reply.readException();
        }
        finally {
          _reply.recycle();
          _data.recycle();
        }
      }
      @Override public void getConnectedNodes(com.xiaomi.xms.wearable.node.INodeCallback callback) throws android.os.RemoteException
      {
        android.os.Parcel _data = android.os.Parcel.obtain();
        android.os.Parcel _reply = android.os.Parcel.obtain();
        try {
          _data.writeInterfaceToken(DESCRIPTOR);
          _data.writeStrongInterface(callback);
          boolean _status = mRemote.transact(Stub.TRANSACTION_getConnectedNodes, _data, _reply, 0);
          _reply.readException();
        }
        finally {
          _reply.recycle();
          _data.recycle();
        }
      }
      @Override public void isWearAppInstalled(java.lang.String packageName, com.xiaomi.xms.wearable.node.IWearAppInstalledCallback callback) throws android.os.RemoteException
      {
        android.os.Parcel _data = android.os.Parcel.obtain();
        android.os.Parcel _reply = android.os.Parcel.obtain();
        try {
          _data.writeInterfaceToken(DESCRIPTOR);
          _data.writeString(packageName);
          _data.writeStrongInterface(callback);
          boolean _status = mRemote.transact(Stub.TRANSACTION_isWearAppInstalled, _data, _reply, 0);
          _reply.readException();
        }
        finally {
          _reply.recycle();
          _data.recycle();
        }
      }
      @Override public void launchWearApp(java.lang.String id, java.lang.String packageName, com.xiaomi.xms.wearable.node.IWearAppLaunchedCallback callback) throws android.os.RemoteException
      {
        android.os.Parcel _data = android.os.Parcel.obtain();
        android.os.Parcel _reply = android.os.Parcel.obtain();
        try {
          _data.writeInterfaceToken(DESCRIPTOR);
          _data.writeString(id);
          _data.writeString(packageName);
          _data.writeStrongInterface(callback);
          boolean _status = mRemote.transact(Stub.TRANSACTION_launchWearApp, _data, _reply, 0);
          _reply.readException();
        }
        finally {
          _reply.recycle();
          _data.recycle();
        }
      }
      @Override public void query(java.lang.String id, com.xiaomi.xms.wearable.node.DataItem item, com.xiaomi.xms.wearable.node.IDataCallback callback) throws android.os.RemoteException
      {
        android.os.Parcel _data = android.os.Parcel.obtain();
        android.os.Parcel _reply = android.os.Parcel.obtain();
        try {
          _data.writeInterfaceToken(DESCRIPTOR);
          _data.writeString(id);
          _Parcel.writeTypedObject(_data, item, 0);
          _data.writeStrongInterface(callback);
          boolean _status = mRemote.transact(Stub.TRANSACTION_query, _data, _reply, 0);
          _reply.readException();
        }
        finally {
          _reply.recycle();
          _data.recycle();
        }
      }
      @Override public void subscribe(java.lang.String id, com.xiaomi.xms.wearable.node.DataItem item, com.xiaomi.xms.wearable.node.IDataListener listener) throws android.os.RemoteException
      {
        android.os.Parcel _data = android.os.Parcel.obtain();
        android.os.Parcel _reply = android.os.Parcel.obtain();
        try {
          _data.writeInterfaceToken(DESCRIPTOR);
          _data.writeString(id);
          _Parcel.writeTypedObject(_data, item, 0);
          _data.writeStrongInterface(listener);
          boolean _status = mRemote.transact(Stub.TRANSACTION_subscribe, _data, _reply, 0);
          _reply.readException();
        }
        finally {
          _reply.recycle();
          _data.recycle();
        }
      }
      @Override public void unsubscribe(java.lang.String id, com.xiaomi.xms.wearable.node.DataItem item) throws android.os.RemoteException
      {
        android.os.Parcel _data = android.os.Parcel.obtain();
        android.os.Parcel _reply = android.os.Parcel.obtain();
        try {
          _data.writeInterfaceToken(DESCRIPTOR);
          _data.writeString(id);
          _Parcel.writeTypedObject(_data, item, 0);
          boolean _status = mRemote.transact(Stub.TRANSACTION_unsubscribe, _data, _reply, 0);
          _reply.readException();
        }
        finally {
          _reply.recycle();
          _data.recycle();
        }
      }
      @Override public void sendMessage(java.lang.String id, byte[] data, com.xiaomi.xms.wearable.message.IMessageCallback callback) throws android.os.RemoteException
      {
        android.os.Parcel _data = android.os.Parcel.obtain();
        android.os.Parcel _reply = android.os.Parcel.obtain();
        try {
          _data.writeInterfaceToken(DESCRIPTOR);
          _data.writeString(id);
          _data.writeByteArray(data);
          _data.writeStrongInterface(callback);
          boolean _status = mRemote.transact(Stub.TRANSACTION_sendMessage, _data, _reply, 0);
          _reply.readException();
        }
        finally {
          _reply.recycle();
          _data.recycle();
        }
      }
      @Override public void addListener(java.lang.String id, com.xiaomi.xms.wearable.message.IMessageListener listener, com.xiaomi.xms.wearable.message.IMessageCallback callback) throws android.os.RemoteException
      {
        android.os.Parcel _data = android.os.Parcel.obtain();
        android.os.Parcel _reply = android.os.Parcel.obtain();
        try {
          _data.writeInterfaceToken(DESCRIPTOR);
          _data.writeString(id);
          _data.writeStrongInterface(listener);
          _data.writeStrongInterface(callback);
          boolean _status = mRemote.transact(Stub.TRANSACTION_addListener, _data, _reply, 0);
          _reply.readException();
        }
        finally {
          _reply.recycle();
          _data.recycle();
        }
      }
      @Override public void removeListener(java.lang.String id, com.xiaomi.xms.wearable.message.IMessageCallback callback) throws android.os.RemoteException
      {
        android.os.Parcel _data = android.os.Parcel.obtain();
        android.os.Parcel _reply = android.os.Parcel.obtain();
        try {
          _data.writeInterfaceToken(DESCRIPTOR);
          _data.writeString(id);
          _data.writeStrongInterface(callback);
          boolean _status = mRemote.transact(Stub.TRANSACTION_removeListener, _data, _reply, 0);
          _reply.readException();
        }
        finally {
          _reply.recycle();
          _data.recycle();
        }
      }
      @Override public void setServiceConnectedListener(com.xiaomi.xms.wearable.IServiceConnectedListener listener) throws android.os.RemoteException
      {
        android.os.Parcel _data = android.os.Parcel.obtain();
        android.os.Parcel _reply = android.os.Parcel.obtain();
        try {
          _data.writeInterfaceToken(DESCRIPTOR);
          _data.writeStrongInterface(listener);
          boolean _status = mRemote.transact(Stub.TRANSACTION_setServiceConnectedListener, _data, _reply, 0);
          _reply.readException();
        }
        finally {
          _reply.recycle();
          _data.recycle();
        }
      }
      @Override public void sendNotify(java.lang.String id, com.xiaomi.xms.wearable.notify.NotificationData data, com.xiaomi.xms.wearable.notify.INotifyCallback callback) throws android.os.RemoteException
      {
        android.os.Parcel _data = android.os.Parcel.obtain();
        android.os.Parcel _reply = android.os.Parcel.obtain();
        try {
          _data.writeInterfaceToken(DESCRIPTOR);
          _data.writeString(id);
          _Parcel.writeTypedObject(_data, data, 0);
          _data.writeStrongInterface(callback);
          boolean _status = mRemote.transact(Stub.TRANSACTION_sendNotify, _data, _reply, 0);
          _reply.readException();
        }
        finally {
          _reply.recycle();
          _data.recycle();
        }
      }
    }
    static final int TRANSACTION_getServiceApiLevel = (android.os.IBinder.FIRST_CALL_TRANSACTION + 0);
    static final int TRANSACTION_checkPermission = (android.os.IBinder.FIRST_CALL_TRANSACTION + 1);
    static final int TRANSACTION_checkPermissions = (android.os.IBinder.FIRST_CALL_TRANSACTION + 2);
    static final int TRANSACTION_requestPermission = (android.os.IBinder.FIRST_CALL_TRANSACTION + 3);
    static final int TRANSACTION_getConnectedNodes = (android.os.IBinder.FIRST_CALL_TRANSACTION + 4);
    static final int TRANSACTION_isWearAppInstalled = (android.os.IBinder.FIRST_CALL_TRANSACTION + 5);
    static final int TRANSACTION_launchWearApp = (android.os.IBinder.FIRST_CALL_TRANSACTION + 6);
    static final int TRANSACTION_query = (android.os.IBinder.FIRST_CALL_TRANSACTION + 7);
    static final int TRANSACTION_subscribe = (android.os.IBinder.FIRST_CALL_TRANSACTION + 8);
    static final int TRANSACTION_unsubscribe = (android.os.IBinder.FIRST_CALL_TRANSACTION + 9);
    static final int TRANSACTION_sendMessage = (android.os.IBinder.FIRST_CALL_TRANSACTION + 10);
    static final int TRANSACTION_addListener = (android.os.IBinder.FIRST_CALL_TRANSACTION + 11);
    static final int TRANSACTION_removeListener = (android.os.IBinder.FIRST_CALL_TRANSACTION + 12);
    static final int TRANSACTION_setServiceConnectedListener = (android.os.IBinder.FIRST_CALL_TRANSACTION + 13);
    static final int TRANSACTION_sendNotify = (android.os.IBinder.FIRST_CALL_TRANSACTION + 14);
  }
  /** @hide */
  public static final java.lang.String DESCRIPTOR = "com.xiaomi.xms.wearable.IWearableInterface";
  public int getServiceApiLevel() throws android.os.RemoteException;
  public void checkPermission(java.lang.String id, com.xiaomi.xms.wearable.auth.Permission permission, com.xiaomi.xms.wearable.auth.IPermissionCheckCallback listener) throws android.os.RemoteException;
  public void checkPermissions(java.lang.String id, com.xiaomi.xms.wearable.auth.Permission[] permissions, com.xiaomi.xms.wearable.auth.IPermissionsCheckCallback listener) throws android.os.RemoteException;
  public void requestPermission(java.lang.String id, com.xiaomi.xms.wearable.auth.Permission[] permissions, com.xiaomi.xms.wearable.auth.IPermissionCallback listener) throws android.os.RemoteException;
  public void getConnectedNodes(com.xiaomi.xms.wearable.node.INodeCallback callback) throws android.os.RemoteException;
  public void isWearAppInstalled(java.lang.String packageName, com.xiaomi.xms.wearable.node.IWearAppInstalledCallback callback) throws android.os.RemoteException;
  public void launchWearApp(java.lang.String id, java.lang.String packageName, com.xiaomi.xms.wearable.node.IWearAppLaunchedCallback callback) throws android.os.RemoteException;
  public void query(java.lang.String id, com.xiaomi.xms.wearable.node.DataItem item, com.xiaomi.xms.wearable.node.IDataCallback callback) throws android.os.RemoteException;
  public void subscribe(java.lang.String id, com.xiaomi.xms.wearable.node.DataItem item, com.xiaomi.xms.wearable.node.IDataListener listener) throws android.os.RemoteException;
  public void unsubscribe(java.lang.String id, com.xiaomi.xms.wearable.node.DataItem item) throws android.os.RemoteException;
  public void sendMessage(java.lang.String id, byte[] data, com.xiaomi.xms.wearable.message.IMessageCallback callback) throws android.os.RemoteException;
  public void addListener(java.lang.String id, com.xiaomi.xms.wearable.message.IMessageListener listener, com.xiaomi.xms.wearable.message.IMessageCallback callback) throws android.os.RemoteException;
  public void removeListener(java.lang.String id, com.xiaomi.xms.wearable.message.IMessageCallback callback) throws android.os.RemoteException;
  public void setServiceConnectedListener(com.xiaomi.xms.wearable.IServiceConnectedListener listener) throws android.os.RemoteException;
  public void sendNotify(java.lang.String id, com.xiaomi.xms.wearable.notify.NotificationData data, com.xiaomi.xms.wearable.notify.INotifyCallback callback) throws android.os.RemoteException;
  /** @hide */
  static class _Parcel {
    static private <T> T readTypedObject(
        android.os.Parcel parcel,
        android.os.Parcelable.Creator<T> c) {
      if (parcel.readInt() != 0) {
          return c.createFromParcel(parcel);
      } else {
          return null;
      }
    }
    static private <T extends android.os.Parcelable> void writeTypedObject(
        android.os.Parcel parcel, T value, int parcelableFlags) {
      if (value != null) {
        parcel.writeInt(1);
        value.writeToParcel(parcel, parcelableFlags);
      } else {
        parcel.writeInt(0);
      }
    }
  }
}
